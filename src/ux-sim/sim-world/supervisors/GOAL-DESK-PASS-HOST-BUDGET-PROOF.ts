// DESK-PASS-UNCHANGED-JOB-REREAD · test universe, synthetic hosts and jobs only: the real desk store and the real desk pass.
// S: 12-22 12:45 KST a desk pass started 3 jobs while 170 waited on «launch tick budget» with room on ten hosts, and most passes
//    died at 120 s: each one read the 12,000 job files ten times. Launches fell from 150-300 an hour to 29.
// Q: does a pass fill every host up to its own budget — never past it, never onto an avoided host — and does it open a job file
//    again only when that file changed?
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type DeskStore } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'GOAL-DESK-PASS-HOST-BUDGET-PROOF';
const now = Date.parse('2026-12-22T03:45:00Z');
const HOSTS = ['sim-a', 'sim-b', 'sim-c', 'sim-d', 'sim-e'];
const ask = (store: DeskStore, i: number, avoid?: string) => submit(store, loadJobKinds(), { by: 'sim', kind: 'pr-facts',
  params: { pr: String(1000 + i), head: String(i).padStart(40, 'a'), old: 'false', policy: 'sim', ...(avoid ? { avoid_hosts: avoid } : {}) } }, now + i).job;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id, title: 'One pass starts work on every host with room, each up to its own budget', async run(ctx) {
    try {
      const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now), kinds = loadJobKinds(), per = kinds.desk.admission!.newPerTick;
      const pass = (desk: DeskStore, hosts: readonly string[]) => dispatchOnce(desk, kinds, { nowMs: now + 1000, runnerHost: 'sim-hq', alive: () => true, kill() {}, loadPerCore: () => 4,
        room: (lane) => (lane === 'test-run' ? hosts.map((host) => ({ host, free: 12 })) : []), registryHosts: () => new Set(hosts), launch: () => process.pid });
      for (let i = 0; i < 60; i++) ask(store, i);
      const first = pass(store, HOSTS), perHost = HOSTS.map((h) => first.launched.filter((j) => j.host === h).length);
      ctx.recorder.event('desk.host-budget', { perHost, waiting: first.waiting?.length });
      assert.deepEqual(perHost, HOSTS.map(() => per));
      // The lane ceiling still bounds the total: the next pass stops there although every host has room left.
      const second = pass(store, HOSTS);
      assert.equal(first.launched.length + second.launched.length, kinds.desk.admission!.laneCap);
      // sim-a has spent its budget and sim-b has room, but these jobs avoid sim-b: the fifth waits for sim-a.
      const narrow = fileDeskStore(join(ctx.universeRoot, 'narrow'), () => now);
      for (let i = 0; i <= per; i++) ask(narrow, i, 'sim-b');
      const held = pass(narrow, ['sim-a', 'sim-b']);
      assert.deepEqual(held.launched.map((j) => j.host), Array.from({ length: per }, () => 'sim-a'));
      assert.match(held.waiting?.[0]?.why ?? '', /launch tick budget/u);
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
  { id: id + '-REREAD', title: 'An unchanged job file is not opened again; a changed, new or removed one is seen at once', async run(ctx) {
    try {
      const root = join(ctx.universeRoot, 'desk'), store = fileDeskStore(root, () => now), other = fileDeskStore(root, () => now);
      const jobs = [0, 1, 2].map((i) => ask(store, i)), file = join(root, 'jobs', `${jobs[0]!.key}.json`);
      assert.equal(store.list().length, 3);
      chmodSync(file, 0o000); // opening it now fails; its name, time and size are unchanged
      const again = store.list();
      chmodSync(file, 0o600);
      assert.equal(again.length, 3);
      (again[0] as { status: string }).status = 'spoiled'; // a caller's edit never reaches the next reader
      assert.equal(store.list()[0]!.status, 'queued');
      other.write({ ...jobs[1]!, by: 'mis' }); // same length, another writer
      other.remove(jobs[2]!.key);
      const extra = ask(other, 3);
      assert.deepEqual(store.list().map((j) => [j.key, j.by]), [[jobs[0]!.key, 'sim'], [jobs[1]!.key, 'mis'], [extra.key, 'sim']]);
      ctx.recorder.event('desk.reread', { seen: 3 });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  } },
];
