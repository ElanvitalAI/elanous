// Exercise the shipped individual landing path with a held PR absent from the open-PR snapshot.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { snapshotPath } from '../../../kit/gh-governor/open-pr-snapshot.js';
import { carriedHere } from '../../../land-graph/train/live.js';
import { assert, fixture } from './BUNDLE-live-fixture.js';
import { simWorldScenarios as existing } from './HELD-WORK-DOES-NOT-RIDE-ALONG.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-HELD-WORK-DOES-NOT-RIDE-ALONG', title: 'A held PR missing from the snapshot cannot ride along',
  async run(ctx) {
    try {
      assert(existing.map(s => s.id).join(',') === 'HELD-WORK-DOES-NOT-RIDE-ALONG', 'every scenario in the existing held-work pack must be included');
      const old = [];
      for (const scenario of existing) old.push(await scenario.run(ctx));
      assert(old.length === existing.length && old.length > 0 && old.every(result => result.ok), `all existing held-work checks: ${JSON.stringify(old)}`);
      const f = fixture(join(ctx.universeRoot, `${ctx.engine}-missing-held`));
      const git = f.git;
      git('checkout', '-q', '--detach', f.cars[2]!.head);
      writeFileSync(join(f.repo, 'carrier.txt'), 'carrier\n');
      git('add', 'carrier.txt'); git('commit', '-qm', 'carrier');
      const head = git('rev-parse', 'HEAD');
      git('update-ref', 'refs/pull/5/head', head); git('checkout', '-q', 'worker');
      const car = { ...f.cars[4]!, head, files: ['plain-3.txt', 'carrier.txt'] };
      const at = new Date().toISOString(), key = 'cheap-check-5', receiptPath = join(f.root, `${key}.json`);
      writeFileSync(receiptPath, JSON.stringify({ key, attempt: 1, head, main: f.main, rc: 0, verdict: 'GREEN', failures: [] }));
      liveDeskStore(f.stateRoot).write({ key, kind: 'cheap-check', status: 'done', params: { pr: '5', head, main: f.main }, attempt: 1, queuedAt: at, updatedAt: at, endedAt: at, result: { rc: 0, receiptPath } } as never);
      const file = snapshotPath(f.stateRoot, { slug: `${ctx.engine}-missing-held/repo`, cwd: f.repo });
      mkdirSync(dirname(file), { recursive: true }); mkdirSync(join(f.stateRoot, 'land-graph'), { recursive: true });
      writeFileSync(file, JSON.stringify({ v: 1, slug: null, fetchedAt: Date.now(), prs: [] }));
      writeFileSync(join(f.stateRoot, 'land-graph/holds.json'), JSON.stringify({ 3: { by: 'DIRECTOR', reason: 'read first', at: '2026-12-25T00:00:00Z' } }));
      assert(carriedHere(f, 6, f.cars[5]!.head, ['plain-6.txt']) === null, 'missing snapshot: unrelated #6 must remain free');
      writeFileSync(join(f.stateRoot, 'land-graph/holds.json'), JSON.stringify({ 30: { by: 'DIRECTOR', reason: 'unread', at: '2026-12-25T00:00:00Z' } }));
      assert(carriedHere(f, 5, head, car.files)?.includes('cannot tell whether it carries #30'), 'missing snapshot: unread remote head must be named and refused');
      writeFileSync(join(f.stateRoot, 'land-graph/holds.json'), JSON.stringify({ 3: { by: 'DIRECTOR', reason: 'read first', at: '2026-12-25T00:00:00Z' } }));
      const why = carriedHere(f, 5, head, car.files);
      assert(carriedHere(f, 5, head, car.files)?.includes('#3'), 'repeated read must still name #3');
      const result = await f.run([car]);
      assert(!f.merged().includes(5), `missing snapshot: carrier #5 merged: ${f.merged()}`);
      assert(why?.includes('#3'), `missing snapshot: held #3 was not named: ${why}`);
      assert(result.sentBack.some(x => x.pr === 5 && x.why.includes('#3')), `missing snapshot: merge door did not name #3: ${JSON.stringify(result.sentBack)}`);
      assert(!f.merged().includes(5) && result.sentBack.some(x => x.pr === 5 && x.why.includes('#3')), 'carrier #5 must not merge and its refusal must name held #3');
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
  },
}];
