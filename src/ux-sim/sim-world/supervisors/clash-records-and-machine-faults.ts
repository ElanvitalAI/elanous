import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { mergeRegistry } from '../../../kit/smart-merge/registry-merge.js';
import { fileDeskStore, submit, dispatchOnce, finish, parseJobKinds, jobAvoidNow } from '../../../kit/gate-desk/index.js';
import { runOffloadJob } from '../../../kit/gate-desk/live.js';
import { runInterrupted } from '../../../land-graph/smart-merge/tests-here.js';
import { queueHeadMoves, notMeasuredHeadMove } from '../../../land-graph/smart-merge/head-move.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-RECORDS-AND-MACHINE-FAULTS', title: 'Records merge by key and machines that did not finish do not say red',
  async run(ctx) {
    try {
      const expectPath = 'src/ux-sim/worlds/expect/supervisors/example.json';
      const b = JSON.stringify({ entries: { old: { title: 'old', reason: 'old', greenSince: 'old' }, removed: { expect: 'green' } } });
      const o = JSON.stringify({ entries: { old: { title: 'branch', reason: 'branch', greenSince: 'branch' }, removed: { expect: 'green' }, added: { expect: 'green' } } });
      const t = JSON.stringify({ entries: { old: { title: 'main', reason: 'main', greenSince: 'main' } } });
      const merged = mergeRegistry(expectPath, b, o, t);
      assert.ok(merged.ok); assert.deepEqual(JSON.parse(merged.text).entries, { old: { title: 'main', reason: 'main', greenSince: 'main' }, added: { expect: 'green' } });
      const path = 'graphs/policies/ops-values.yaml';
      const base = 'version: 1\nkeys:\n  a: { max: 1 }\n  b: { max: 2 }\n';
      const branch = 'version: 1\nkeys:\n  money: { type: money, max: 3 }\n  a: { max: 1 }\n  b: { max: 2 }\n';
      const main = 'version: 1\nkeys:\n  a: { max: 2 }\n  money: { type: money, max: 3 }\n  b: { max: 4 }\n';
      assert.deepEqual(mergeRegistry(path, base, branch, main), { ok: true, text: main });
      const clash = mergeRegistry(path, base, branch.replace('max: 3', 'max: 5'), main);
      assert.ok(!clash.ok && clash.semantic && clash.keys.some(k => k.includes('money')));
      const permissions = mergeRegistry(path, base, branch.replace('money:', 'permissions:'), main.replace('money:', 'permissions:').replace('max: 3', 'max: 9'));
      assert.ok(!permissions.ok && permissions.semantic && permissions.keys.some(k => k.includes('permissions')));
      assert.ok(!mergeRegistry('release/public-export.yaml', 'exclude:\n  - secret/**\n', 'exclude: []\n', 'exclude:\n  - secret/**\n  - private/**\n').ok);
      assert.equal(runInterrupted({ status: null, error: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) }, ''), true);
      assert.equal(runInterrupted({ status: null, signal: 'SIGKILL' }, ''), true);
      assert.equal(runInterrupted({ status: 1 }, '(fail) real red'), false);

      const root = join(ctx.universeRoot, `records-${ctx.seed}`); mkdirSync(root, { recursive: true });
      const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
      const store = fileDeskStore(root, () => 0);
      const make = (nonce: string) => submit(store, kinds, { kind: 'offload-run', by: 'land-graph-head-move', params: { repo: '.', snapshot: 'a'.repeat(40), cmd: '["solver"]', cwd: '.', nonce, head_move: '1' } }, 0).job;
      let now = 1000, pid = 10;
      const dispatch = () => dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'hq0', alive: () => true, kill: () => {}, launch: () => ++pid, room: lane => lane === 'test-run' ? [{ host: 'one', free: 4 }, { host: 'two', free: 2 }] : [], registryHosts: () => new Set(['one', 'two']) });
      const timed = (key: string) => { const job = store.read(key)!; const r = runOffloadJob(job, { stateRoot: root, timeoutMs: 1000, runRemote: () => ({ kind: 'ran', host: job.host!, rc: 75, commit: 'a'.repeat(40), ms: 1, stdout: Buffer.from('{"outcome":"not-measured"}\n'), stderr: Buffer.alloc(0) }) }); assert.ok(!('busy' in r)); finish(store, key, job.attempt, r, ++now); };
      const first = make('first'); dispatch(); assert.equal(store.read(first.key)!.host, 'one'); timed(first.key); dispatch();
      assert.equal(store.read(first.key)!.host, 'two'); finish(store, first.key, 2, { rc: 0 }, ++now); assert.equal(store.read(first.key)!.status, 'done');
      const second = make('second'); dispatch(); timed(second.key); dispatch(); assert.equal(store.read(second.key)!.host, 'two'); timed(second.key); dispatch(); assert.equal(store.read(second.key)!.status, 'failed');
      assert.equal(store.read(second.key)!.result?.solverOutcome, 'not-measured');
      assert.ok(jobAvoidNow({ params: { head_move_not_measured: '1', avoid_hosts: 'one' }, queuedAt: new Date(0).toISOString() }, { avoidSoftAfterMin: 1 }, 1_000_000).avoid.has('one'));

      const pr = (number: number) => ({ number, head: `head${number}`, state: 'OPEN', base: 'main', headRef: `pr${number}`, title: 'change', headMove: 'CONFLICTING', draft: false }) as PrInfo;
      const p = pr(1), fresh = pr(2), red = pr(3), ledger = join(root, 'land-graph', 'head-moves.jsonl'); mkdirSync(join(root, 'land-graph'), { recursive: true });
      const old = { at: 1, observed: 1, pr: 1, head: p.head, event: 'clash', why: 'given up after 3 tries', stamp: 'old' };
      writeFileSync(ledger, [old, { ...old, pr: 3, head: red.head, why: 'branch red' }].map(x => JSON.stringify(x)).join('\n') + '\n');
      const asked: number[] = [];
      queueHeadMoves(root, [p, fresh, red], 10_000_000, new Set(), () => false, x => { asked.push(x.number); return 'job'; }, 'main'); assert.deepEqual(asked, [2, 1]);
      const rows = readFileSync(ledger, 'utf8').trim().split('\n').map(x => JSON.parse(x)); const stamp = rows.at(-1).stamp;
      writeFileSync(ledger, [1, 2, 3].map(i => JSON.stringify({ ...old, stamp, event: 'retry', observed: i })).join('\n') + '\n' + JSON.stringify({ ...old, stamp }) + '\n');
      asked.length = 0; queueHeadMoves(root, [p], 20_000_000, new Set(), () => false, x => { asked.push(x.number); return 'job'; }, 'main'); assert.deepEqual(asked, []);
      notMeasuredHeadMove(root, fresh, 30, 30); assert.equal(JSON.parse(readFileSync(ledger, 'utf8').trim().split('\n').at(-1)!).why, 'not measured on two servers');
      ctx.recorder.event('clash-records-and-machine-faults', { records: true, anotherServer: true, stamps: true });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
