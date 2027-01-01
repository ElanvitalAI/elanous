import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { writeMetaPr } from '../kit/pr-facts/meta-batch.js';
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

test('a server that cannot read GitHub judges by the PR text headquarters sent with the job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kept-meta-'));
  try {
    const head = heads.get(old)!;
    const sources = { merged: heads, landedHead: () => head, cacheDir: dir, prMeta: () => null, receipt: () => null, security: () => [],
      contractReview: () => ({ reviewCoreClear: true, securityClear: false }) } as unknown as CollectorDeps;
    const mirror = { head: () => null, paths: () => [], ownChange: () => '', delta: () => null };
    const run = () => collectFleetFacts(old, head, JSON.parse(JSON.stringify(snapshotSources(sources, old, head))), '.', async () => new Map(), mirror);
    await expect(run()).rejects.toThrow('PR metadata unavailable or moved');
    writeMetaPr(join(dir, 'pr-meta.json'), old, { head: 'c'.repeat(40), files: ['x.ts'], body: 'another head' });
    await expect(run()).rejects.toThrow('PR metadata unavailable or moved');
    writeMetaPr(join(dir, 'pr-meta.json'), old, { head, files: ['x.ts'], body: 'text' });
    expect((await run()).facts.files).toEqual(['x.ts']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
