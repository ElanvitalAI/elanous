import { deepStrictEqual, ok } from 'node:assert/strict';
import { resolve } from 'node:path';
import { composeLlmAccounts } from '../../../kit/resource-facts/llm-pack.js';
import { readOne } from '../../../kit/resource-facts/llm-pack-reader.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-3512E70930EEAC81D66B-REST-REMAINING',
  title: 'ACP caps follow the shipped and synthetic stop lines',
  async run() {
    const dir = resolve(import.meta.dir, '../../../../graphs/policies/llm');
    const accounts = readOne(resolve(dir, 'accounts.yaml'));
    const hands = readOne(resolve(dir, 'hands.yaml'));
    deepStrictEqual([accounts.error, hands.error], [null, null]);
    ok(accounts.raw && hands.raw, 'the shipped account and hand policies must be readable');
    const raw = { accounts: accounts.raw, hands: hands.raw, uses: {} };
    const shipped = { claude: { subscription_cap_percent: 80 }, agy: { subscription_cap_percent: 95 } };
    deepStrictEqual(composeLlmAccounts(raw).acp_windows, shipped);
    const synthetic = {
      ...raw,
      hands: { ...raw.hands, claude_code: { fuel: { stop_at: 0.95 } } },
      accounts: { ...raw.accounts, agy: { groups: {
        first: { windows: { weekly: { stop_at: 0.95 } } },
        second: { windows: { five_hour: { stop_at: 1 } } },
      } } },
    };
    const expected = { claude: { subscription_cap_percent: 95 }, agy: { subscription_cap_percent: 95 } };
    deepStrictEqual(composeLlmAccounts(synthetic).acp_windows, expected);
    deepStrictEqual(composeLlmAccounts(synthetic).acp_windows, expected, 'repeated composition stays the same');
    const stricter = { ...synthetic, accounts: { ...synthetic.accounts, agy: { groups: {
      first: { windows: { weekly: { stop_at: 0.95 } } },
      second: { windows: { five_hour: { stop_at: 0.75 } } },
    } } } };
    deepStrictEqual(composeLlmAccounts(stricter).acp_windows, { claude: { subscription_cap_percent: 95 }, agy: { subscription_cap_percent: 75 } });
    deepStrictEqual(composeLlmAccounts(raw).acp_windows, shipped, 'synthetic inputs do not alter the shipped pack');
    return { ok: true };
  },
}];
