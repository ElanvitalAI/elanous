import { deepStrictEqual, equal, notEqual, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { parseMix, paceRowsWithBudgets, payerFactors, type MixPolicy } from '../../../kit/resource-facts/llm-mix.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-LLM-USAGE-PARTICIPATION-CURVE-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Subscription participation tapers before the window cap and returns after reset',
  async run(ctx) {
    try {
      const raw = parse(readFileSync(join(import.meta.dir, '../../../../graphs/policies/llm/mix.yaml'), 'utf8'));
      const { policy, errors } = parseMix(raw);
      deepStrictEqual(errors, []);
      ok(policy);
      const { claude, codex, agy, grok } = raw.hq_relay.backends;
      const now = Date.UTC(2026, 11, 19);
      function measure(mix: MixPolicy, provider: string, usedPercent: number | null, cap = 80) {
        // Keep nonzero measurements in the even band. At 96% even a warm window must give zero.
        const rows = paceRowsWithBudgets([{ provider, account: 'sample', usedPercent, status: 'ok', resetsIn: cap === 80 ? '6h' : '1h' }],
          { [provider]: cap }, mix, now);
        equal(rows.length, 1);
        equal(rows[0]!.state, usedPercent === null ? 'unknown' : usedPercent >= cap ? 'at_cap' : usedPercent === 96 ? 'warm' : 'even');
        return payerFactors(rows, mix, null, now)[provider];
      }
      const weekly = [claude, grok].map(({ payer }) =>
        [55, 65, 72, 80, 85, null].map(used => measure(policy, payer, used)));
      for (const factors of weekly) deepStrictEqual(factors, [1, 0.6, 0.16, 0, 0, 1]);
      const other = [codex, agy].map(({ payer }) =>
        [85, 92, 96, null].map(used => measure(policy, payer, used, 100)));
      for (const factors of other) deepStrictEqual(factors, [0.3, 0.06, 0, 1]);
      const disabled = parseMix({ ...raw, usage_curve: { ...raw.usage_curve, enabled: false } });
      deepStrictEqual(disabled.errors, []);
      ok(disabled.policy);
      const step = measure(disabled.policy, claude.payer, 72);
      equal(step, 1);
      notEqual(step, 0.16);
      ctx.recorder.event('usage-curve.result', { weekly, other, step, control: 'RED-as-expected' });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error), reason: 'Subscription curve or disabled control differs' };
    }
  },
}];
