// The nightly scene check replaced clear-sweep in #62957. Exercise its actual scene measurement and desk receipt.
import assert from 'node:assert/strict';
import { measureScenes } from '../../../land-graph/train/night-scenes.js';
import { mainSuitePass, mainSuiteResult, parseMainSuitePolicy } from '../../../kit/gate-desk/main-suite.js';
import { finish, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'CLEAR-WORLDS-170504C16B13';
const head = 'a'.repeat(40);
const job: Job = {
  schema: 1, key: 'synthetic', kind: 'main-suite', by: 'synthetic', params: { head },
  status: 'running', attempt: 1, submittedAt: '2026-12-30T13:00:00Z',
  queuedAt: '2026-12-30T13:00:00Z', updatedAt: '2026-12-30T13:00:00Z', host: 'synthetic',
};
const packs = ['first.yaml', 'unreached.yaml'];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id,
  title: 'A timed-out scene check leaves unreached packs unknown; a clean check has no failures or unknowns',
  async run(ctx) {
    try {
      let now = 0;
      const calls: string[] = [];
      const timed = await measureScenes(packs, {
        scenes: p => p === 'first.yaml' ? ['FIRST'] : ['UNREACHED'],
        now: () => now,
        run: async p => {
          calls.push(p);
          // source: src/land-graph/train/night-scenes.test.ts — advance the synthetic clock past the piece deadline.
          now = 60_000;
          return { failing: [], unable: [] };
        },
      }, { minutes: 1, atOnce: 1 });
      assert.deepEqual(calls, ['first.yaml']);
      assert.deepEqual(timed, { ran: 1, failing: [], left: ['unreached.yaml'], unable: [] });
      const receipt = (report: typeof timed) => mainSuiteResult(job, {
        kind: 'ran', rc: 0, commit: head, host: 'synthetic', ms: 1,
        stderr: Buffer.from(''), stdout: Buffer.from(`__CLEAR_PIECE__=${JSON.stringify(report)}\n`),
      });
      assert.deepEqual(receipt(timed), { rc: 0, receipt: { head, failures: [], ran: 1, left: ['unreached.yaml'], unable: [] } });
      const clean = await measureScenes(packs, {
        scenes: p => p === 'first.yaml' ? ['FIRST'] : ['UNREACHED'],
        now: () => 0,
        run: async () => ({ failing: [], unable: [] }),
      }, { minutes: 1, atOnce: 1 });
      assert.deepEqual(clean, { ran: 2, failing: [], left: [], unable: [] });
      assert.deepEqual(receipt(clean), { rc: 0, receipt: { head, failures: [], ran: 2, left: [], unable: [] } });
      // source: src/land-graph/train/night-scenes.test.ts — wait for the real piece timer while a synthetic pack never answers.
      const stuck = await measureScenes(packs, {
        scenes: p => p === 'first.yaml' ? ['FIRST'] : ['UNREACHED'],
        now: Date.now,
        run: async () => await new Promise<never>(() => {}),
      }, { minutes: 0.005, atOnce: 1 });
      assert.deepEqual(stuck, { ran: 0, failing: [], left: ['first.yaml', 'unreached.yaml'], unable: [] });

      const actualPacks = ['src/ux-sim/worlds/packs/ops/first.yaml', 'src/ux-sim/worlds/packs/ops/unreached.yaml'];
      const settle = (name: string, report: typeof timed) => {
        const root = join(ctx.universeRoot, name), store = liveDeskStore(root), kinds = loadJobKinds();
        const policy = { ...parseMainSuitePolicy(readFileSync(join(process.cwd(), 'graphs/policies/main-suite.yaml'), 'utf8')), pieces: 1 };
        const at = Date.parse('2026-12-30T13:00:00Z');
        const notices: (string | null)[] = [];
        const ports = { main: () => head, files: () => actualPacks, landed: () => new Set<number>(), board: () => { throw Error('no failing scene should create a cell'); }, unfinished: (s: string | null) => notices.push(s) };
        assert.equal(mainSuitePass(store, kinds, policy, ports, root, at), null);
        const j = store.list('main-suite-')[0]!;
        store.write({ ...j, status: 'running', host: 'synthetic', startedAt: new Date(at).toISOString() });
        const path = join(store.root, 'receipts', j.key, 'receipt.json');
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, JSON.stringify({ failures: report.failing, ran: report.ran, left: report.left.map(p => p === 'unreached.yaml' ? actualPacks[1] : actualPacks[0]), unable: report.unable }));
        finish(store, j.key, j.attempt, { rc: 0 }, at);
        const row = mainSuitePass(store, kinds, policy, ports, root, at);
        assert.equal(mainSuitePass(store, kinds, policy, ports, root, at), null);
        return { row, notices };
      };
      const interrupted = settle('interrupted', timed);
      assert.deepEqual([interrupted.row?.status, interrupted.row?.failing, interrupted.row?.unmeasured], ['unfinished', 0, ['1/1: no time left for 1 files, the first is src/ux-sim/worlds/packs/ops/unreached.yaml']]);
      const finished = settle('clean', clean);
      assert.deepEqual([finished.row?.status, finished.row?.failing, finished.row?.unmeasured, finished.notices], ['finished', 0, [], [null]]);
      ctx.recorder.event('clear-worlds.measured', { timed, stuck, clean, interrupted: interrupted.row, finished: finished.row });
      return { ok: true };
    } catch (e) {
      return simWorldFailure('nightly scene check did not preserve the expected outcomes', String(e));
    }
  },
}];
