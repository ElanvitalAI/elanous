import { afterAll, beforeAll } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLlmAccountPack, resetLlmAccountPackCache } from '../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../kit/resource-facts/llm-decide.js';
import { llmAccountsViewYaml } from '../kit/resource-facts/llm-pack.js';
import { CODEX_PROVIDER_ID } from './codex-cli-home.js';

const KEYS = ['LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER'] as const;

/** A codex mission launch refuses without an account policy and a signed-in account. Give this test file the shipped pack, an empty
 *  ledger (every account at L0) and one fake login, so tests about the mission itself reach the launch. */
export function useSignedInCodexAccount(): void {
  let root = '';
  const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]));
  const reset = () => { resetLlmAccountPackCache(); resetLlmDecisionCache(); };
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'codex-account-fixture-'));
    const home = join(root, 'codex-home');
    mkdirSync(home);
    writeFileSync(join(home, 'auth.json'), '{}');
    writeFileSync(join(root, 'pack.yaml'), llmAccountsViewYaml());
    process.env.LLM_ACCOUNT_POLICY_PACK = join(root, 'pack.yaml');
    process.env.LLM_ACCOUNT_POLICY_OVERLAY = join(root, 'overlay.yaml');
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'events.jsonl');
    reset();
    const accounts = loadLlmAccountPack().pack!.providers[CODEX_PROVIDER_ID]!.accounts;
    const homes = Object.fromEntries(Object.keys(accounts).map(a => [a, { homes: [home] }]));
    writeFileSync(join(root, 'overlay.yaml'), JSON.stringify({ providers: { [CODEX_PROVIDER_ID]: { accounts: homes } } }));
    reset();
  });
  afterAll(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    reset();
    rmSync(root, { recursive: true, force: true });
  });
}
