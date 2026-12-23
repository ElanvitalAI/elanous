import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { applyCodexCliHome, type LiveCodexHomePorts } from '../../../agent-mission/codex-cli-home.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { _resetCodexRotationPinForTesting, _setCodexAccountOutboundSenderForTesting, _setRotationConfigReaderForTesting, resolveCodexAccountForRun, rotatedCodexChild } from '../../../oauth/codex-account-store.js';
import { withCodexAccountOverride } from '../../../oauth/codex-account-override.js';
import { codexOwnerMirrorAuthPath } from '../../../oauth/codex-owner-mirror.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = join(ctx.universeRoot, 'codex-fixture');
  mkdirSync(root, { recursive: true });
  const keys = ['LLM_ACCOUNT_POLICY_PACK', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_STATE_DIR', 'ELANOUS_LLM_MODE', 'ELANOUS_CODEX_ACCOUNT', 'CODEX_HOME', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH', 'ELANOUS_RUN_ID'] as const;
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  const config = getElanousConfigDirOverride();
  try {
    for (const k of keys) delete process.env[k];
    setElanousConfigDir(root);
    process.env.ELANOUS_STATE_DIR = root;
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
    ctx.recorder.event('unnamed-default-refused', { roads: 3, pinned, own });
    return { ok: true };
  } finally {
    for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config);
    _setRotationConfigReaderForTesting(null); _setCodexAccountOutboundSenderForTesting(null); _resetCodexRotationPinForTesting();
  }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'CODEX-UNNAMED-NEVER-DEFAULT', title: 'Unnamed fleet launches refuse default, but an owner keeps their login', run }];
