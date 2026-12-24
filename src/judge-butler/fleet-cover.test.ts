import { expect, test } from 'bun:test';
import { collectPrFacts, type CollectorDeps } from './collector.js';
import { collectFleetFacts, fleetFacts, snapshotSources } from '../kit/pr-facts/fleet.js';
import type { PrFacts } from './done-when.js';

const scene = 'CHILD-HARNESS-BG-SUBAGENT-WAIT';
const old = 101, repair = 102;
const heads = new Map([[old, 'a'.repeat(40)], [repair, 'b'.repeat(40)]]);
const diff = `diff --git a/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml b/src/ux-sim/worlds/packs/supervisors/child-harness-bg-subagent-wait.yaml\n+  - id: ${scene}\n+    module: src/ux-sim/sim-world/supervisors/child-harness-bg-subagent-wait.ts\n`;

test('headquarters and separately collected fleet facts agree on a covered finding', async () => {
  const meta = (pr: number) => ({ head: heads.get(pr)!, files: ['x.ts'], title: 'test', body: pr === repair ? `covers #${old} r1 core ① scene=${scene}` : '' });
  const sources: CollectorDeps = { merged: heads, landedHead: pr => heads.get(pr) ?? null, prMeta: meta,
    receipt: () => null, security: () => [], ownChange: pr => pr === repair ? diff : '',
    contractReview: (pr, _head, supplies) => ({ reviewCoreClear: pr === old && !!supplies?.some(s => s.target === old && s.pr === repair && s.scene === scene), securityClear: false }) };
  const hq = collectPrFacts([old, repair], sources).get(old)?.reviewCoreClear;
  const rows = new Map<number, PrFacts>();
  for (const pr of [old, repair]) {
    const result = await collectFleetFacts(pr, heads.get(pr)!, snapshotSources(sources, pr, heads.get(pr)!), '.', async () => new Map([[pr, meta(pr)]]),
      { head: () => null, paths: () => [], ownChange: sources.ownChange!, delta: () => null });
    rows.set(pr, result.facts);
  }
  const cache = { tier: () => 'reuse', cached: (pr: number) => rows.get(pr), beginPass: () => {}, flush: () => {} };
  const store = { withLock: (_: string, run: () => unknown) => run() };
  const fleet = fleetFacts({ cache: cache as never, sources, store: store as never, kinds: {} as never, build: null, policyHash: null, main: null, version: 'test', pending: () => {} })([old, repair]);
  expect(hq, 'headquarters expected true').toBe(true);
  expect(fleet.get(old)?.reviewCoreClear, 'fleet expected true but returned false').toBe(true);
});
