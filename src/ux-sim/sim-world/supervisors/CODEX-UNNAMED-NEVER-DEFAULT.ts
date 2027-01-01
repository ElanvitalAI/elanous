import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { workerScript } from '../../../orchestration/backends.js';
import { dirname, join } from 'node:path';
import { applyCodexCliHome, type LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _resetCodexRotationPinForTesting, _setCodexAccountOutboundSenderForTesting, _setRotationConfigReaderForTesting, resolveCodexAccountForRun, rotatedCodexChild } from '../../../oauth/codex-account-store.js';
import { withCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import { codexOwnerMirrorAuthPath } from '../../../oauth/codex-owner-mirror.js';
import { parse, stringify } from 'yaml';
import { llmAccountsViewYaml } from '../../../kit/resource-facts/llm-pack.js';
import { resetLlmAccountPackCache } from '../../../kit/resource-facts/llm-accounts.js';
import { resetLlmDecisionCache } from '../../../kit/resource-facts/llm-decide.js';
import { CodexAccountRefusedError } from '../../../kit/resource-facts/codex-account-refusal.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'codex-fixture');
  mkdirSync(root, { recursive: true });
  const keys = ['LLM_ACCOUNT_POLICY_PACK', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_LLM_MODE', 'ELANOUS_CODEX_ACCOUNT', 'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_RUN_ID'] as const;
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const config = getElanousConfigDirOverride();
  try {
    for (const k of keys) delete process.env[k];
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    process.env.ELANOUS_LLM_MODE = 'real';
    process.env.LLM_ACCOUNT_POLICY_PACK = join(root, 'absent.yaml');
    process.env.RESOURCE_FACTS_LEDGER = join(root, 'ledger.jsonl');
    _setCodexAccountOutboundSenderForTesting(() => true);
    _setRotationConfigReaderForTesting(() => ({ llm: {} }) as never);
    _resetCodexRotationPinForTesting();
    const mirror = codexOwnerMirrorAuthPath();
    mkdirSync(dirname(mirror), { recursive: true });
    const expiresAt = Date.now() + 3_600_000;
    const accessToken = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(expiresAt / 1000), 'https://api.openai.com/auth': { chatgpt_account_id: 'synthetic-default' } })).toString('base64url')}.s`;
    writeFileSync(mirror, JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', source: 'mirror', accountUuid: 'synthetic-default', chatGPT: { accountId: 'synthetic-default' }, codexHome: join(root, 'default'), tokens: { accessToken, refreshToken: '', expiresAt, tokenType: 'Bearer' } }, 'openai-codex:team': { authMode: 'chatgpt', source: 'mirror', accountUuid: 'synthetic-team', codexHome: join(root, 'team'), tokens: { accessToken: 'expired', refreshToken: '', expiresAt: 0, tokenType: 'Bearer' } } } }));
    const row = (account: string) => ({ provider: 'openai-codex', account, id: `openai-codex:${account}`, routable: true, level: 'L0', skip: { value: false, winner: null }, credits: { value: false, winner: null } });
    const decision = { revision: 'r', accounts: [row('team'), row('default')], route: { 'openai-codex': ['team', 'default'] }, stateAt: 'x', stateStale: false } as never;
    const ports = (fleet: boolean): LiveCodexHomePorts => ({ decision: () => decision, refusal: { hqUnread: () => false, mayBill: () => false }, fleet: () => fleet, pace: () => ({}), home: () => join(root, 'owner'), accounts: () => [{ account: 'team', homes: [join(root, 'team')] }, { account: 'default', homes: [join(root, 'default')] }], hasLogin: h => h === join(root, 'default') });
    const refuse = (label: string, action: () => unknown, expected: string) => {
      try { return `${label}: returned ${JSON.stringify(action())}`; } catch (e) { const message = String(e); return message.includes(expected) ? null : `${label}: ${message}`; }
    };
    const failures = [refuse('provider', () => resolveCodexAccountForRun(process.env), 'nobody named an account'), refuse('child', () => rotatedCodexChild(process.env), 'nobody named an account'), refuse('CLI', () => applyCodexCliHome({}, {}, ports(true)), 'Codex launch refused')].filter(Boolean);
    if (failures.length) return { ok: false, reason: 'unnamed-default-not-refused', diff: JSON.stringify(failures) };
    const pinned = withCodexAccountOverride('default', () => resolveCodexAccountForRun(process.env).name);
    const own = applyCodexCliHome({}, {}, ports(false)).account;
    if (pinned !== 'default' || own !== 'default') return { ok: false, reason: 'explicit-or-own-login-lost', diff: JSON.stringify({ pinned, own }) };
    // A separate borrower host: the policy declares the free accounts, but its only login is default.
    // Keep the old inputs above intact; this fixture exercises the real readers and live CLI ports.
    const liveRoot = join(ctx.universeRoot, 'default-only');
    const extraKeys = ['HOME', 'LLM_ACCOUNT_POLICY_OVERLAY', 'ELANOUS_SUBSTRATE'] as const;
    const extraSaved = Object.fromEntries(extraKeys.map(k => [k, process.env[k]]));
    try {
      mkdirSync(liveRoot, { recursive: true });
      setElanousConfigDir(liveRoot);
      Object.assign(process.env, { HOME: liveRoot, ELANOUS_STATE_DIR: liveRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_SUBSTRATE: 'pod', ELANOUS_REMOTE_CODEX_ACCESS_ONLY: '1', LLM_ACCOUNT_POLICY_PACK: join(liveRoot, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(liveRoot, 'no-overlay.yaml'), RESOURCE_FACTS_LEDGER: join(liveRoot, 'ledger.jsonl') });
      _setRotationConfigReaderForTesting(null);
      _resetCodexRotationPinForTesting();
      // A borrowable default, not the shipped owner-only default: preserve all credits values.
      const pack = parse(llmAccountsViewYaml());
      delete pack.providers['openai-codex'].accounts.default.only_on;
      writeFileSync(process.env.LLM_ACCOUNT_POLICY_PACK!, stringify(pack));
      resetLlmAccountPackCache(); resetLlmDecisionCache();
      const mirrorDir = join(liveRoot, '.elanous/remote-parent-credentials/cli-mirror');
      const defaultHome = join(mirrorDir, 'codex-default');
      mkdirSync(defaultHome, { recursive: true });
      const liveMirror = JSON.stringify({ version: 1, providers: { 'openai-codex': { authMode: 'chatgpt', source: 'mirror', accountUuid: 'synthetic-default', chatGPT: { accountId: 'synthetic-default' }, codexHome: defaultHome, tokens: { accessToken, refreshToken: '', refresh_token: '', expiresAt, tokenType: 'Bearer' } } } });
      writeFileSync(join(mirrorDir, 'auth.json'), liveMirror);
      writeFileSync(join(defaultHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: accessToken } }));
      const storeMirror = codexOwnerMirrorAuthPath();
      mkdirSync(dirname(storeMirror), { recursive: true });
      writeFileSync(storeMirror, liveMirror);
      const check = (label: string, action: () => unknown, accepts: (e: unknown) => boolean, expected: string): string | null => {
        try { return `${label}: expected ${expected}; observed return ${JSON.stringify(action())}`; }
        catch (e) { return accepts(e) ? null : `${label}: expected ${expected}; observed ${String(e)}`; }
      };
      const storeRefusal = (e: unknown) => e instanceof CodexAccountRefusedError && e.account === 'default' && e.message === 'Codex account refused: default — nobody named an account and none of team · third · fourth can run now; name one with ELANOUS_CODEX_ACCOUNT';
      const liveFailures = [
        check('provider', () => resolveCodexAccountForRun(process.env), storeRefusal, 'unnamed default refusal'),
        check('child', () => rotatedCodexChild(process.env), storeRefusal, 'unnamed default refusal'),
        check('CLI', () => applyCodexCliHome({ ...process.env }), e => e instanceof Error && e.message === 'Codex launch refused: no eligible account — policy denied or verified login unavailable', 'no eligible account refusal'),
      ].filter(Boolean);
      // If the worker forgets to select a home, codex would see this host login.
      mkdirSync(join(liveRoot, '.codex'), { recursive: true });
      writeFileSync(join(liveRoot, '.codex', 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: accessToken } }));
      const workerDir = join(liveRoot, 'worker');
      const job = { id: 'synthetic', prompt: 'synthetic prompt', title: 'synthetic', round: 1, worker: { id: 'synthetic', kind: 'codex', role: 'test' } } as Parameters<typeof workerScript>[0];
      const workerFailure = check('workerScript', () => workerScript(job, workerDir, process.env), storeRefusal, 'unnamed default refusal before script creation');
      if (workerFailure) liveFailures.push(workerFailure);
      if (existsSync(join(workerDir, 'synthetic.sh'))) liveFailures.push('workerScript: expected no launch script; observed synthetic.sh');
      const livePinned = withCodexAccountOverride('default', () => resolveCodexAccountForRun(process.env).name);
      if (livePinned !== 'default') liveFailures.push(`explicit: expected default; observed ${livePinned}`);
      if (liveFailures.length) return { ok: false, reason: 'live-default-only-host', diff: liveFailures.join('\n') };
      // Separately, a standalone customer has just their own default login and no fleet.
      const customer = join(ctx.universeRoot, 'customer');
      const customerHome = join(customer, 'codex');
      mkdirSync(customerHome, { recursive: true });
      setElanousConfigDir(customer);
      Object.assign(process.env, { HOME: customer, ELANOUS_STATE_DIR: customer, ELANOUS_STATE_DIR_SOURCE: 'explicit', LLM_ACCOUNT_POLICY_PACK: join(customer, 'pack.yaml'), LLM_ACCOUNT_POLICY_OVERLAY: join(customer, 'no-overlay.yaml'), RESOURCE_FACTS_LEDGER: join(customer, 'ledger.jsonl') });
      delete process.env.ELANOUS_REMOTE_CODEX_ACCESS_ONLY;
      const customerPack = parse(llmAccountsViewYaml());
      customerPack.providers['openai-codex'].order = ['default'];
      customerPack.providers['openai-codex'].accounts = { default: { subscription_cap_percent: 95, credits: false, homes: [customerHome] } };
      writeFileSync(process.env.LLM_ACCOUNT_POLICY_PACK!, stringify(customerPack));
      writeFileSync(join(customerHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token: accessToken } }));
      resetLlmAccountPackCache(); resetLlmDecisionCache(); _resetCodexRotationPinForTesting();
      const customerChoice = applyCodexCliHome({ ...process.env });
      if (customerChoice.account !== 'default' || customerChoice.home !== customerHome) return { ok: false, reason: 'customer-login-lost', diff: `expected customer default at ${customerHome}; observed ${JSON.stringify(customerChoice)}` };
      ctx.recorder.event('live-default-only-refused', { roads: 3, pinned: livePinned, customer: customerChoice.account });
    } finally {
      for (const k of extraKeys) { if (extraSaved[k] === undefined) delete process.env[k]; else process.env[k] = extraSaved[k]; }
      resetLlmAccountPackCache(); resetLlmDecisionCache();
    }
    ctx.recorder.event('unnamed-default-refused', { roads: 3, pinned, own });
    return { ok: true };
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config);
    _setRotationConfigReaderForTesting(null); _setCodexAccountOutboundSenderForTesting(null); _resetCodexRotationPinForTesting();
  }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'CODEX-UNNAMED-NEVER-DEFAULT', title: 'Unnamed fleet launches refuse default, but an owner keeps their login', run }];
