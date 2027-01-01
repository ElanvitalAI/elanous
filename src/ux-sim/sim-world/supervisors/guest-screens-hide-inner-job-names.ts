import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { deviceLine, type LineNews } from '../../../device-door/device-line.js';
import { createDeviceList, doorKeys } from '../../../device-door/device-list.js';
import { createDeviceDoor } from '../../../device-door/door.js';
import { createElanousSources } from '../../../device-door/elanous-sources.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as existing } from './guest-plain-title-earlier-scene.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-SCREENS-HIDE-INNER-JOB-NAMES',
  title: 'Guest screens name what was made, not the planner’s work',
  async run(ctx) {
    const earlier = await existing[0]!.run(ctx);
    if (!earlier.ok) return earlier;
    const root = join(ctx.universeRoot, 'plain-job-titles');
    mkdirSync(join(root, 'device-door'), { recursive: true });
    const undo: (() => void)[] = [];
    try {
      const store = new ExecRequestStore(root);
      const runner = new ExecRequestRunner({ root, store, callLLM: async () => { throw new Error('unexpected model call'); } });
      // A made-up planner's five seats and a recorded host approval; the door, runner and store are real.
      const titles = ['환영 문구 작성 및 사람 확인', '초안 COO short-text 안내문 작성', 'welcome draft and human approval', '작성 및 사람 확인 초안', '(작성)'];
      const expected = ['환영 문구', '안내문', 'welcome', '글 한 편', '글 한 편'];
      const item = store.create('일', undefined, 'phone');
      const graphId = 'ordinary-graph', runId = 'approved-run';
      mkdirSync(join(root, 'graph-runs', graphId), { recursive: true });
      writeFileSync(join(root, 'graph-runs', graphId, `${runId}.json`), JSON.stringify({ nodes: [{ kind: 'hitl', decidedBy: 'host', output: JSON.stringify({ outcome: 'approved' }) }] }));
      item.status = 'done'; item.seats = titles.map((title) => ({ seat: 'COO', title, graphId, runId, status: 'done' })); store.save(item);
      const guestFile = join(root, 'device-door', 'can-do.json');
      writeFileSync(guestFile, JSON.stringify({ guests: true }), { mode: 0o600 }); // not-policy: only the host can set the day
      const door = createDeviceDoor({ keys: await doorKeys(root), devices: createDeviceList(root), lookMs: 15, sources: createElanousSources({ runner, ledger: new DecisionLedger({ stateDir: root }), root, configDir: root }) }); // not-policy: quick polling in a local rehearsal
      undo.push(() => door.close());
      const news: LineNews[] = [];
      const line = deviceLine({ address: `127.0.0.1:${door.listen('127.0.0.1', 0)}`, kind: 'lg', name: '거실', news: (m) => news.push(m) }); undo.push(line.stop);
      const wait = async <T>(find: () => T | undefined | false, what: string): Promise<T> => {
        for (let n = 0; n < 600; n++) { // not-policy: bounded local rehearsal
          const found = find(); if (found) return found;
          await Bun.sleep(10); // wait-reason: allow the local device and door to exchange updates
        }
        throw new Error(`expected ${what}; observed no matching update`);
      };
      const digits = await wait(() => news.find((m) => m.k === 'digits'), 'pairing digits');
      const accepted = door.accept((digits as { digits: string }).digits, { may: ['see'], titles: true, answers: true });
      assert.ok(accepted.ok, `expected pairing accepted; observed ${JSON.stringify(accepted)}`);
      const latest = () => news.filter((m) => m.k === 'work').at(-1);
      const rows = () => { const work = latest(); return work?.k === 'work' ? work.list.filter((w) => w.parent === item.id) : []; };
      await wait(() => rows().length === titles.length, 'all five guest job titles');
      let observed = rows().map((w) => w.name);
      assert.deepEqual(observed, expected, `expected guest titles ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}`);
      const parent = latest();
      const parentName = parent?.k === 'work' ? parent.list.find((w) => w.i === item.id)?.name : undefined;
      assert.equal(parentName, expected.join(', '), `expected guest parent title ${expected.join(', ')}; observed ${parentName}`);
      writeFileSync(guestFile, JSON.stringify({ guests: false }));
      store.save({ ...item, summary: ' ' }); // The store announces a real change after the day changes.
      await wait(() => rows().map((w) => w.name).join('|') === titles.join('|'), `ordinary titles ${JSON.stringify(titles)}; observed ${JSON.stringify(rows().map((w) => w.name))}`);
      observed = rows().map((w) => w.name);
      assert.deepEqual(observed, titles, `expected ordinary titles ${JSON.stringify(titles)}; observed ${JSON.stringify(observed)}`);
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error)); }
    finally { for (const f of undo.reverse()) f(); }
  },
}];
