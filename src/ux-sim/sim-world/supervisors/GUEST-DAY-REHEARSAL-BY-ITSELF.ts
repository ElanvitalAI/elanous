import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { rehearse } from '../../../device-door/rehearse.js';
import { REHEARSAL_LINE_COUNT } from '../../../device-door/rehearse-lines.js';
import { installedGraphs } from '../../../exec-requests/planner.js';
import { ExecRequestRunner } from '../../../exec-requests/runner.js';
import { ExecRequestStore } from '../../../exec-requests/store.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const wait = async (ms: number): Promise<void> => { await Bun.sleep(ms); }; // wait-reason: the scene advances the made-up clock through ordinary asynchronous door turns
const failure = (expected: string, observed: unknown): never => { throw new Error(`expected ${expected}; observed ${String(observed)}`); };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GUEST-DAY-REHEARSAL-BY-ITSELF',
  title: 'Made-up guests rehearse the evening through the real door and leave no rehearsal trace',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const root = join(ctx.universeRoot, 'guest-day-rehearsal');
    mkdirSync(root, { recursive: true });
    const graphs = await installedGraphs();
    const runner = new ExecRequestRunner({ root, store: new ExecRequestStore(root), graphs: async () => graphs, callLLM: async () => JSON.stringify({ outcome: 'ok', text: '연습 문장', summary: '연습 문장' }) });
    try {
      const report = await rehearse({ root, minutes: 1, seed: ctx.seed, runner, sleep: wait });
      assert.equal(report.rows.length, REHEARSAL_LINE_COUNT, `expected all ${REHEARSAL_LINE_COUNT} sentences in the table; observed ${report.rows.length}`);
      assert.equal(report.heard, REHEARSAL_LINE_COUNT, `expected all sentences heard by the shipped door; observed ${report.heard}`);
      assert.equal(report.rows.every((row) => row.seconds !== null), true, `expected seconds for every row; observed ${JSON.stringify(report.rows)}`);
      assert.equal(report.rows.every((row) => row.ended === 'done' || row.ended === 'failed' || row.ended === 'refused'), true, `expected an ending for every row; observed ${JSON.stringify(report.rows)}`);
      assert.equal(report.waitedForPerson.length, 0, `expected no rehearsal yes; observed waits for ${report.waitedForPerson.join(', ')}`);
      assert.equal(new ExecRequestStore(root).list().length, 0, `expected no rehearsal requests; observed ${new ExecRequestStore(root).list().length}`);
      assert.equal(existsSync(join(root, 'guest-book', 'guest-book.html')), false, `expected no rehearsal book entry; observed a guest book file`);
      assert.equal(existsSync(join(root, 'drawings')), false, `expected no rehearsal drawings; observed drawing files`);

      // E1: stop after the middle and verify the made rows are cleaned, with a failure that states both sides.
      const interruptedRoot = join(ctx.universeRoot, 'guest-day-rehearsal-interrupted');
      mkdirSync(interruptedRoot, { recursive: true });
      await rehearse({ root: interruptedRoot, minutes: 1, seed: ctx.seed, runner: new ExecRequestRunner({ root: interruptedRoot, store: new ExecRequestStore(interruptedRoot), graphs: async () => graphs }), sleep: wait, stopAfter: 9 });
      const interruptedRequests = new ExecRequestStore(interruptedRoot).list().length;
      if (interruptedRequests !== 0) failure('stopped rehearsal requests to be removed; observed', interruptedRequests);

      // E2: a pre-existing real request is never one of the rehearsal's request ids and remains in the store.
      const liveRoot = join(ctx.universeRoot, 'guest-day-rehearsal-live');
      mkdirSync(liveRoot, { recursive: true });
      const liveStore = new ExecRequestStore(liveRoot), live = liveStore.create('real guest meanwhile', undefined, 'device');
      const liveRunner = new ExecRequestRunner({ root: liveRoot, store: liveStore, graphs: async () => graphs });
      const liveReport = await rehearse({ root: liveRoot, minutes: 1, seed: ctx.seed, runner: liveRunner, sleep: wait, stopAfter: 1 });
      void liveReport;
      if (!liveStore.get(live.id)) failure('real guest request to remain; observed it was deleted', 'missing');
      assert.equal(readdirSync(liveRoot).some((name) => name === 'exec-requests'), true, 'expected the real guest request store to remain');
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`expected the rehearsal contract to pass; observed ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    }
  },
}];
