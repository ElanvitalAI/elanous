import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-GUARD-PARTIAL-CLONE',
  title: 'Retry promisor merge-tree failures and notify GUARDIAN once per head',
  async run({ universeRoot, recorder }) {
    const path = join(universeRoot, 'federation.yaml');
    writeFileSync(path, 'org:\n  duties:\n    landing: OP\n    veto: JUD\n');
    const pr: PrInfo = {
      number: 101, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Guard candidate', author: 'sim-author', files: ['src/example.ts'],
      headRef: 'sim/candidate', createdAt: '2026-12-17T12:00:00Z',
    };
    const posts: string[] = [];
    const retries: boolean[] = [];
    let merged = false;
    let tick = 0;
    const deps: LandDeps = {
      now: () => new Date(Date.UTC(2026, 11, 17, 12, tick)),
      stateRoot: universeRoot, mode: 'live', synthetic: true, slots: 1, org: { path },
      listPrs: async () => [pr],
      prNow: async () => ({ ...pr, state: merged ? 'MERGED' : 'OPEN' }),
      receipt: () => ({ dir: join(universeRoot, 'receipt'), head: pr.head, host: 'sim',
        rawDir: '', focused: ['src/example.test.ts'], focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      staleRevert(_pr, retry) {
        retries.push(!!retry);
        if (tick < 3) throw new Error(`git merge-tree --write-tree base head failed: exit=128 signal=none stderr="${'x'.repeat(350)} fatal: could not fetch abc from promisor remote"`);
        if (tick === 3) return { ok: true };
        throw new Error('git merge-tree --write-tree base head failed: exit=1 signal=none conflicts=lazy-fetch.ts stdout="CONFLICT" stderr=""');
      },
      land: async () => { merged = true; return { rc: 0, text: '' }; },
      post: to => { posts.push(to); }, record: () => {},
    };
    const snapshots = [];
    for (; tick < 3; tick++) {
      await tickLand(deps);
      const rows = readLedger(universeRoot);
      snapshots.push([rows.filter(r => r.event === 'guard.unmeasured' && r.action === 'wait').length,
        rows.filter(r => r.event === 'refused').length, rows.filter(r => r.event === 'card').length, [...posts], merged]);
    }
    const recovered = await tickLand(deps);
    tick++;
    merged = false;
    pr.number = 102; pr.head = 'b'.repeat(40);
    await tickLand(deps);
    const actual = { snapshots, retries, landed: recovered.landed,
      refusals: readLedger(universeRoot).filter(r => r.event === 'refused').map(r => r.cls) };
    const expected = {
      snapshots: [[1, 0, 0, [], false], [2, 0, 1, ['GUARDIAN'], false], [3, 0, 1, ['GUARDIAN'], false]],
      retries: [false, true, true, true, false], landed: [101], refusals: ['merge-conflict'],
    };
    recorder.event('guard-retries', { actual, expected });
    return isDeepStrictEqual(actual, expected) ? { ok: true } :
      { ok: false, reason: 'Unexpected guard retry or refusal', diff: JSON.stringify(actual) };
  },
}];
