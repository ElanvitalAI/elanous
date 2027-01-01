import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../kit/gate-desk/index.js';
import { parsePrAgingPolicy, prAgingPolicyPath } from '../kit/pr-aging/index.js';
import { rehomeDesk } from './land-desk.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';

test('an old clean ready head without a check is requested once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'old-ready-head-'));
  try {
    const now = new Date('2026-12-26T00:00:00Z');
    const pr: PrInfo = { number: 81234, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'old ready', author: 'HAND', files: ['src/x.ts'], mergeableNow: true, updatedAt: '2026-10-01T00:00:00Z' };
    const org = join(root, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const store = fileDeskStore(join(root, 'desk'), () => now.getTime());
    const rehome = rehomeDesk(store, kinds, 10, () => ({ stranded: false, why: 'none' }), () => now.getTime());
    const deps: LandDeps = { now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org },
      listPrs: async () => [pr], prNow: async () => pr, receipt: () => null, olderReceiptHead: () => null,
      focused: () => 'unreadable', security: () => [], land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
      prAging: parsePrAgingPolicy(readFileSync(prAgingPolicyPath(), 'utf8')), headTimes: () => new Map([[pr.head, Date.parse('2026-10-01T00:00:00Z')]]), rehome };
    await tickLand(deps);
    await tickLand(deps);
    expect(store.list().map(j => [j.kind, j.params.pr, j.params.head, j.status])).toEqual([['pregate-light', '81234', 'a'.repeat(40), 'queued']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
