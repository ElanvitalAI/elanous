import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileDeskStore, parseJobKinds } from '../../../kit/gate-desk/index.js';
import { rehomeDesk } from '../../../land-graph/land-desk.js';
import { decide, tickLand, type Facts, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { markPrListComplete } from '../../../land-graph/pr-list-completeness.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-58820-PROOF',
  title: 'A partial inventory supplies the current ready head; a strict inventory refuses it',
  async run(ctx) {
    const now = new Date('2026-12-26T00:00:00Z');
    const pr: PrInfo = { number: 101, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'fixture', author: 'HAND', files: ['src/x.ts'], mergeableNow: true };
    const kinds = parseJobKinds(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    for (const strict of [false, true]) {
      const root = join(ctx.universeRoot, strict ? 'strict' : 'normal');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(root, { recursive: true });
      const org = join(root, 'org.yaml');
      writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
      const store = fileDeskStore(join(root, 'desk'), () => now.getTime());
      const deps: LandDeps = { now: () => now, stateRoot: root, mode: 'live', slots: 0, org: { path: org },
        listPrs: async () => markPrListComplete([pr], false), prNow: async () => pr,
        receipt: () => null, olderReceiptHead: () => null, focused: () => 'unreadable', security: () => [],
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
        rehome: rehomeDesk(store, kinds, 10, () => ({ stranded: false, why: 'none' }), () => now.getTime()),
        heldBeforeReceipt: () => ({ admit: false, cls: 'review-required', why: 'no receipt yet' }),
        reviewHold: () => ({ admit: true, via: 'clear', why: 'clear' }), stopOnIncompleteList: strict };
      const tick = await tickLand(deps);
      const jobs = store.list().map(j => [j.kind, j.params.pr, j.params.head]);
      ctx.recorder.event('ready-head', { strict, skipped: tick.skipped, error: tick.error, jobs });
      if (strict ? tick.skipped !== 'gh-error' || jobs.length !== 0 :
        tick.error !== undefined || JSON.stringify(jobs) !== JSON.stringify([['pregate-light', '101', pr.head]]))
        return simWorldFailure(JSON.stringify({ strict, skipped: tick.skipped, error: tick.error, jobs }), 'partial inventory admission');
    }
    // A simulated receipt is evidence of the decision path, not a real pregate receipt.
    const oldHead = 'b'.repeat(40);
    const facts: Facts = { pr, receipt: null, olderReceiptHead: oldHead, focused: null, hold: null, security: [], landedBefore: false };
    const stale = decide(facts);
    const receipt: Receipt = { head: pr.head, dir: 'fixture', host: 'fixture', focused: ['test'], rawDir: 'fixture', contractScenes: 'green' };
    const current = decide({ ...facts, receipt, olderReceiptHead: null, focused: { pass: 1, fail: 0 } });
    const failed = decide({ ...facts, receipt, olderReceiptHead: null, focused: { pass: 0, fail: 1 } });
    ctx.recorder.event('receipt-transition', { stale: stale.cls, current: current.action, failed: failed.action });
    if (stale.cls !== 'stale-head' || current.action !== 'land' || failed.action === 'land')
      return simWorldFailure(JSON.stringify({ stale, current, failed }), 'same-head receipt decision');
    return { ok: true };
  },
}];
