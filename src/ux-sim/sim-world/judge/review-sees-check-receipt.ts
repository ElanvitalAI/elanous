import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { HEAD_B, HEAD_C } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { runDeltaMergeFixture } from '../supervisors/review-delta-invalid-after-merge.js';
import type { SimWorldScenario } from '../types.js';

/** The real review command reads the receipts the landing gate wrote; only GitHub, git and the reviewer's words are made up. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-SEES-CHECK-RECEIPT',
  title: 'The reviewer is told which tests ran on this very head, and nothing when none did',
  async run(ctx) {
    const before = process.env.ELANOUS_SEAT_STATE, got: Record<string, unknown> = {};
    try {
      for (const [name, lane, head] of [['passed', 'PREGATE-GREEN', HEAD_B], ['failed', 'PREGATE-RED', HEAD_B], ['another head', 'PREGATE-GREEN', HEAD_C]] as const) {
        const root = join(ctx.universeRoot, `receipt-${ctx.seed}-${ctx.engine}-${name.replaceAll(' ', '-')}`), dir = join(root, 'seats', 'RES/evidence', lane, `46088-${head.slice(0, 12)}-sim-a`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'receipt.json'), JSON.stringify({ pr: 46088, head, host: 'sim-a', focused: ['src/ran.test.ts'], steps: [{ name: 'focused', exit: lane === 'PREGATE-RED' ? 1 : 0 }],
          ...(lane === 'PREGATE-GREEN' ? { status: 'LIGHT_PASS_NOT_FULL_GATE' } : {}) }));
        process.env.ELANOUS_SEAT_STATE = join(root, 'seats');
        const seen = await runDeltaMergeFixture(root, { merge: false, overBudget: false, explicitBaseline: true, rows: [1, 2, 3, 4, 5].map(n => `DELTA-FINDING ${n}: FIXED | seen`) });
        let prompt = '';
        await reviewPullRequest(seen.inputs[0]!, async text => { prompt = String(text); return ''; });
        got[name] = [prompt.includes('- ran: src/ran.test.ts'), prompt.includes('on sim-a at'), prompt.includes(': FAILED.'), prompt.includes('Do not report that a test listed here was not run')];
      }
    } finally { if (before === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = before; }
    ctx.recorder.event('review.check-receipt', got);
    const want = { passed: [true, true, false, true], failed: [true, true, true, false], 'another head': [false, false, false, false] };
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: JSON.stringify({ got, want }) };
  },
}];
