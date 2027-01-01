import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { eraseGuestRequests } from '../../../device-door/erase-guests.js';
import { keepDrawing, keptDrawingsFolder } from '../../../device-door/kept-drawings.js';
import { takeDown } from '../../../device-door/taken-down.js';
import { guestDrawingKeep, drawingsFolder, GUEST_DRAWING_GRAPH } from '../../../exec-requests/guest-drawing.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { getElanousConfigDir, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ERASE-KEEPS-WHAT-THE-HOST-CHOSE', title: 'A chosen drawing survives erasing',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'kept-drawings-scene'); mkdirSync(root, { recursive: true });
    const oldSource = getElanousConfigDirOverrideSource(), oldConfig = oldSource ? getElanousConfigDir() : undefined;
    setElanousConfigDir(root); const undo: (() => void)[] = [];
    try {
      // wait-reason: the real door publishes asynchronously; bound the socket wait.
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => { for (let n = 0; n < 600; n++) { const x = find(); if (x) return x; await Bun.sleep(10); } throw new Error(`expected ${what}; observed no matching message`); }; // not-policy: bounded test wait
      const store = new ExecRequestStore(root), runner = new ExecRequestRunner({ root, store, graphs: async () => [], callLLM: async () => { throw new Error('unexpected AI call'); } });
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: fast test polling
      undo.push(() => door.close());
      const news: LineNews[] = [], line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'appletv', name: 'TV', news: m => news.push(m) }); undo.push(line.stop);
      const digits = await wait(() => news.find(m => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see', 'say'], titles: true, answers: true });
      assert.ok(accepted.ok, `expected pairing accepted; observed ${JSON.stringify(accepted)}`);
      await wait(() => news.some(m => m.k === 'welcome'), 'welcome');
      const ids: string[] = [], runs: string[] = [], ask = '우주를 나는 고래 그려 줘';
      for (let n = 0; n < 3; n++) { // not-policy: three invented drawings
        const item = store.create(ask, undefined, 'device'), run = `sample-${n}`; ids.push(item.id); runs.push(run);
        const shapes = Array.from({ length: 6 }, (_, i) => `<rect x="${n * 10 + i}" y="0" width="1" height="1" fill="#24364B"/>`).join('\n'); // not-policy: six sample shapes
        const result = await guestDrawingKeep({ graphId: GUEST_DRAWING_GRAPH, runId: run, nodeId: run, stateRoot: root, input: {}, graphInput: { ask }, outputs: { draw: `yes\n우주를 나는 고래\n${shapes}` } });
        assert.ok(result.ok, `expected drawing generated; observed ${JSON.stringify(result)}`);
        store.save({ ...item, status: 'done', summary: '우주를 나는 고래', seats: [{ seat: 'artist', title: 'artist', status: 'done', graphId: GUEST_DRAWING_GRAPH, runId: run }], results: [], approvals: [] });
      }
      await wait(() => news.flatMap(m => m.k === 'work' ? [m.list] : []).at(-1)?.filter(w => ids.includes(w.i) && w.result?.svg).length === 3, 'three pictures displayed'); // not-policy: three fixtures
      assert.ok(takeDown(root, store, ids[2]!), 'expected third drawing taken down; observed refusal');
      assert.throws(() => keepDrawing(root, ids[2]!, true), /not on the wall/u, 'expected taken-down drawing rejected; observed acceptance');
      const first = keepDrawing(root, ids[0]!, true), again = keepDrawing(root, ids[0]!, true);
      assert.equal(first, 'kept', `expected kept; observed ${first}`); assert.equal(again, 'already-kept', `expected already-kept; observed ${again}`);
      mkdirSync(join(root, 'device-door'), { recursive: true });
      writeFileSync(join(root, 'device-door', 'guest-day-intervals.json'), JSON.stringify([{ since: '2000-01-01T00:00:00Z', until: '2100-01-01T00:00:00Z' }])); // not-policy: fixture clock interval
      const erased = eraseGuestRequests(root); assert.equal(erased, 3, `expected three erased requests; observed ${erased}`); // not-policy: three fixtures
      const remaining = runs.filter(run => existsSync(join(drawingsFolder(root), `${run}.svg`)));
      assert.deepEqual(remaining, [], `expected no original pictures; observed ${JSON.stringify(remaining)}`);
      const files = readdirSync(keptDrawingsFolder(root)); assert.equal(files.length, 1, `expected one kept file; observed ${JSON.stringify(files)}`);
      const svg = readFileSync(join(keptDrawingsFolder(root), files[0]!), 'utf8');
      assert.ok(svg.includes('<path ') && !svg.includes(ask) && !svg.includes('고래') && !svg.includes(runs[0]!), `expected only shapes without request data; observed ${svg}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); if (oldConfig && oldSource) setElanousConfigDir(oldConfig, oldSource); else resetElanousConfigDir(); }
  },
}];
