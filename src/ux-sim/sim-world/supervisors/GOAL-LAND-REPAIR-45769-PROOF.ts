import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import { classifyDeath } from '../../../loop-agent/bodies/autopsy.js';
import { isDuplicatePrDisposition } from '../../../self-implement/regate-detail.js';
import { simWorldScenarios as autopsyPrDuplicate } from '../nexus/autopsy-pr-duplicate.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PR = 45769;
const REPAIRED_HEAD = 'b'.repeat(40);
const OLD_HEAD = 'c82728178a0f'.padEnd(40, '0');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-45769-PROOF',
  title: 'PR #45769 keeps both behaviours on main and lands only on a green same-head receipt',
  async run(ctx) {
    // 1. Keep #45769's AUTOPSY-PR-DUPLICATE supply-refill behaviour green on merged main.
    const dupRoot = join(ctx.universeRoot, 'autopsy-pr-duplicate');
    mkdirSync(dupRoot, { recursive: true });
    const dupResult = await autopsyPrDuplicate[0]!.run({ ...ctx, universeRoot: dupRoot });
    if (!dupResult.ok) {
      return simWorldFailure(dupResult.diff ?? 'AUTOPSY-PR-DUPLICATE failed', 'PR #45769 supply refill behaviour must stay green');
    }

    // 2. Keep main's plugin-first disposition helper + autopsy classification working together.
    if (!isDuplicatePrDisposition('Duplicate of #45769') || isDuplicatePrDisposition('Superseded by #45769\nDuplicate of #45769')) {
      return simWorldFailure('isDuplicatePrDisposition mismatch', 'duplicate PR disposition helper must classify competing lines accurately');
    }
    const death = classifyDeath({
      id: 'pr-45769',
      kind: 'pr-closed',
      ref: String(PR),
      at: '2026-12-28T00:00:00Z',
      cls: null,
      text: 'Duplicate of #60432',
    });
    if (death.cls !== 'pr:duplicate' || death.basis !== 'text') {
      return simWorldFailure(JSON.stringify(death), 'classifyDeath must classify duplicate PR text via regate-detail helper');
    }

    // 3. Land tick admits only a non-conflicting same-head green receipt for #45769.
    const pr: PrInfo = {
      number: PR,
      head: REPAIRED_HEAD,
      base: 'main',
      draft: false,
      state: 'OPEN',
      title: '[OP] AUTOPSY-PR-DUPLICATE — Skip refill for cells with an active PR',
      author: 'OP',
      files: [
        'src/kit/supply-watermark/index.ts',
        'src/loop-agent/bodies/autopsy.ts',
        'src/self-implement/regate-detail.ts',
      ],
    };

    const cases = ['green', 'wrong-head', 'red', 'conflict', 'review-fail'] as const;
    for (const outcome of cases) {
      const root = join(ctx.universeRoot, outcome);
      mkdirSync(root, { recursive: true });
      const receiptHead = outcome === 'wrong-head' ? OLD_HEAD : REPAIRED_HEAD;
      const receipt: Receipt = {
        dir: root,
        rawDir: root,
        host: 'synthetic',
        head: receiptHead,
        focused: ['src/loop-agent/bodies/autopsy.test.ts', 'src/kit/supply-watermark/supply-watermark.sim.test.ts'],
        focusedExit: outcome === 'red' ? 1 : 0,
        ...(outcome === 'conflict' ? { red: { failed: [{ name: 'merge-main', exit: 1 }] } } : {}),
      };
      let calls = 0;
      const deps: LandDeps = {
        now: () => new Date('2026-12-28T00:00:00Z'),
        stateRoot: root,
        mode: 'live',
        synthetic: true,
        slots: 1,
        listPrs: async () => [pr],
        prNow: async () => pr,
        receipt: (number, wanted) => (number === PR && wanted === receipt.head ? receipt : null),
        olderReceiptHead: () => (outcome === 'wrong-head' ? OLD_HEAD : null),
        reviewHold: (candidate) => {
          if (candidate.head !== REPAIRED_HEAD) {
            throw new Error(`unexpected head ${candidate.head}`);
          }
          return outcome === 'review-fail'
            ? { admit: false as const, cls: 'review-fail' as const, why: 'synthetic failed review' }
            : { admit: true as const, via: 'clear' as const, why: 'synthetic clear review' };
        },
        focused: () => ({ pass: outcome === 'red' ? 0 : 1, fail: outcome === 'red' ? 1 : 0 }),
        security: () => [],
        land: async (_pr, got) => {
          if (got.head !== REPAIRED_HEAD) throw new Error(`wrong head ${got.head}`);
          calls++;
          return { rc: 0, text: 'synthetic merge' };
        },
        post: () => {},
        record: () => {},
      };

      const result = await tickLand(deps);
      if (result.error) {
        return simWorldFailure(result.error, `tickLand failed on ${outcome}`);
      }
      const decision = result.decisions.find(d => d.pr === PR);
      const shouldLand = outcome === 'green';
      if ((decision?.action === 'land') !== shouldLand || calls !== (shouldLand ? 1 : 0) || result.landed.includes(PR) !== shouldLand) {
        return simWorldFailure(JSON.stringify({ outcome, decision, calls, landed: result.landed }), 'unexpected landing decision');
      }
      if (outcome === 'wrong-head' && decision?.cls !== 'stale-head') {
        return simWorldFailure(JSON.stringify(decision), 'wrong-head must classify as stale-head');
      }
      if (outcome === 'conflict' && decision?.cls !== 'merge-conflict') {
        return simWorldFailure(JSON.stringify(decision), 'conflict receipt must classify as merge-conflict');
      }
      if (outcome === 'red' && decision?.cls !== 'baseline-failing-focused') {
        return simWorldFailure(JSON.stringify(decision), 'red focused receipt must classify as baseline-failing-focused');
      }
      ctx.recorder.event('land-repair.45769', { outcome, cls: decision?.cls ?? null, calls });
    }

    return { ok: true };
  },
}];
