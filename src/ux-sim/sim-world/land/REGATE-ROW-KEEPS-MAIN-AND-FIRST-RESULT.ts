import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { resolveCars } from '../../../land-graph/train/live.js';
import { regateWorld } from './GOAL-TRAIN-QUEUE-RESOLUTION-CLAIM-BUSY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REGATE-ROW-KEEPS-MAIN-AND-FIRST-RESULT',
  title: 'The train keeps the re-gate question and every observed job result',
  async run(ctx) {
    async function scene(name: string, pr: number, redFirst: boolean) {
      const root = join(ctx.universeRoot, name);
      const w = await regateWorld(root, pr);
      // regateWorld's bootstrap proves the unknown-facts case; start this case with the compact file empty.
      rmSync(join(w.paths.stateRoot, 'land-graph', 'train-regate.json'), { force: true });
      const git = (...args: string[]) => execFileSync('git', ['-C', w.paths.repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.test', ...args], { encoding: 'utf8' }).trim();
      const base = git('rev-parse', 'HEAD^');
      git('checkout', '-qb', 'main-moved', base);
      writeFileSync(join(w.paths.repo, 'b.ts'), 'export const b = 1;\n'); // the same file, and git can merge the two: a clash is asked no new check
      git('add', 'b.ts'); git('commit', '-qm', 'main moved');
      const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      w.d.receipt = () => ({ dir: join(root, 'green'), head: w.head, base, mtimeMs: Date.now() - 60_000, host: 'sim', focused: [], rawDir: '', focusedExit: 0 });
      w.d.reviewHold = () => ({ admit: true, via: 'clear', why: 'scene review cleared' });
      const store = liveDeskStore(w.paths.stateRoot), kinds = loadJobKinds();
      const rehome = rehomeDesk(store, kinds, 10, () => ({ stranded: false, why: 'available' }));
      const ledger = (row: Record<string, unknown>) => appendFileSync(w.paths.ledgerFile, JSON.stringify(row) + '\n');
      const read = () => readFileSync(w.paths.ledgerFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const stateFile = join(w.paths.stateRoot, 'land-graph', 'train-regate.json');
      const state = () => JSON.parse(readFileSync(stateFile, 'utf8')) as { entries: Array<{ request: Record<string, unknown>; attempts: Record<string, Record<string, unknown>> }> };
      const pass = () => resolveCars([pr], w.paths, w.d, undefined, () => null, { ledger, rehome });
      await pass(); await pass(); await pass();
      const requests = read().filter(r => r.event === 'train.receipt-regate');
      const request = requests.find(r => r.action === 'requested');
      assert.ok(request?.job); assert.equal(request.main, main); assert.equal(request.base, base);
      assert.deepEqual(request.shared, { files: ['b.ts'], count: 1 });
      assert.equal(requests.length, 1);
      assert.equal(state().entries.length, 1);
      const job = store.read(request.job)!;
      if (redFirst) {
        const dir = join(w.paths.seatState, 'RES', 'evidence', 'PREGATE-RED', `${pr}-${w.head.slice(0, 12)}-sim`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr, head: w.head, host: 'sim', steps: [{ name: 'changed-tsc', exit: 1 }] }));
        store.write({ ...job, status: 'failed', result: { rc: 1 }, endedAt: new Date().toISOString() });
        await pass(); await pass(); await pass();
        const first = read().filter(r => r.event === 'train.receipt-regate-result');
        assert.equal(first.length, 1); assert.equal(first[0].result, 'red'); assert.equal(first[0].cause, 'tsc'); assert.equal(first[0].attempt, 1);
        // Re-read the compact projection as a fresh process would before the retry.
        writeFileSync(stateFile, readFileSync(stateFile));
        store.write({ ...job, attempt: 2, status: 'done', result: { rc: 0 }, endedAt: new Date().toISOString() });
        await pass(); await pass(); await pass();
        const all = read().filter(r => r.event === 'train.receipt-regate-result');
        assert.equal(all.length, 2); assert.deepEqual(all[0], first[0]); assert.equal(all[1].result, 'green'); assert.equal(all[1].attempt, 2);
      } else {
        store.write({ ...job, status: 'done', result: { rc: 0 }, endedAt: new Date().toISOString() });
        writeFileSync(stateFile, readFileSync(stateFile));
        await pass(); await pass(); await pass();
        const all = read().filter(r => r.event === 'train.receipt-regate-result');
        assert.equal(all.length, 1); assert.equal(all[0].result, 'green'); assert.equal(all[0].attempt, 1);
      }
      for (const result of read().filter(r => r.event === 'train.receipt-regate-result')) {
        assert.equal(result.job, request.job); assert.equal(result.main, request.main); assert.equal(result.base, request.base);
      }
      assert.equal(Object.values(state().entries[0]!.attempts).length, redFirst ? 2 : 1);
    }
    const missing = await regateWorld(join(ctx.universeRoot, 'missing'), 71901);
    const unknown = missing.rows.find(r => r.event === 'train.receipt-regate')!;
    assert.deepEqual([unknown.main, unknown.base, unknown.shared], [null, null, null]);
    await scene('green', 71902, false);
    await scene('retry', 71903, true);
    ctx.recorder.event('train.regate-proof', { cases: 5 });
    return { ok: true };
  },
}];
