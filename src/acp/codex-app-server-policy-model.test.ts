// CODEX-ACP-RUNS-ITS-MODEL (12-22): 23 reviews and hand jobs ran on the CLI's default (astra) because nobody told the app-server a model.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAppServerAgent } from './codex-app-server-agent.js';
import * as accountStore from '../oauth/codex-account-store.js';
import { codexAccountOfHome } from '../agent-mission/codex-cli-home.js';
import { catalogRoute } from '../kit/resource-facts/llm-catalog.js';
import { customerCliEnv } from '../kit/customer-cli-env.js';

const homes: string[] = [];
afterEach(() => { for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true }); });
const login = (): string => {
  const home = mkdtempSync(join(tmpdir(), 'codex-acp-')); homes.push(home);
  mkdirSync(home, { recursive: true }); writeFileSync(join(home, 'auth.json'), '{}');
  return home;
};

/** One turn against an app-server whose own default is astra: what `turn/start` asked for. */
async function turnModel(env: Record<string, string>, select?: string): Promise<unknown> {
  let asked: unknown = 'no turn';
  const client = new Proxy({}, { get: (_t, key) => key === 'request'
    ? async (method: string, params: { model?: string }) => {
      if (method === 'thread/start') return { thread: { id: 'th-1' }, model: 'gpt-6-astra' };
      if (method === 'turn/start') { asked = params.model; throw new Error('seen'); }
      return {};
    }
    : key === 'then' ? undefined : () => () => {} });
  const child = { on: () => child, once: () => child, removeListener: () => child, kill: () => true, killed: false, pid: 1 };
  const agent = new CodexAppServerAgent({ backendId: 'codex-app-server', cwd: tmpdir(), env, idleTimeoutMs: 0,
    _spawnFactory: () => ({ client, child }) as never,
    _threadIndexForTesting: { put() {}, get: () => null, touch: () => null, list: () => [] } as never });
  const session = await agent.newSession();
  if (select) await agent.selectSessionModel(session, select);
  await agent.prompt(session, [{ type: 'text', text: 'x' }], () => {}).catch(() => undefined);
  await agent.stop().catch(() => undefined);
  return asked;
}

describe('CODEX-ACP-RUNS-ITS-MODEL', () => {
  const terra = catalogRoute('terra-team').modelId;
  test('nobody chose a model on team: the turn asks for the policy\'s, not the CLI\'s default', async () => {
    expect(await turnModel({ ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: login() })).toBe(terra);
  });
  test('a chosen model wins', async () => {
    expect(await turnModel({ ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: login() }, 'gpt-6-sol')).toBe('gpt-6-sol');
  });
  test('the policy cannot name the model of a managed account: no session starts, and the reason says so', async () => {
    const pinned = spyOn(CodexAppServerAgent.prototype, 'selectSessionModel').mockResolvedValue(null);
    try {
      await expect(turnModel({ ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_CODEX_ACCOUNT_HOME: login() })).rejects.toThrow('no session on account team');
      expect(await turnModel({ CODEX_HOME: login() })).toBeUndefined();
    } finally { pinned.mockRestore(); }
  });
  test('a person\'s own login keeps the model of their CLI', async () => {
    expect(await turnModel({ CODEX_HOME: login() })).toBeUndefined();
  });
  test('a caller\'s own home wins over the account the host would have chosen: that home says whose login it is', async () => {
    const rotated = login(), own = login();
    const chosen = spyOn(accountStore, 'rotatedCodexChild').mockReturnValue({ env: { CODEX_HOME: rotated }, account: 'team' });
    try {
      expect(await turnModel({ CODEX_HOME: own })).toBeUndefined();
      expect(await turnModel({ CODEX_HOME: rotated })).toBe(terra);
    } finally { chosen.mockRestore(); }
  });
  test('a home alone names its account: the managed mirror and a declared home', () => {
    const ports = { accounts: () => [{ account: 'team', homes: ['~/.codex-team'] }, { account: 'third', homes: [] }], pace: () => ({}), hasLogin: () => true, home: () => '/h' };
    expect(codexAccountOfHome('/h/.elanous/remote-parent-credentials/cli-mirror/codex-accounts/third', ports)).toBe('third');
    expect(codexAccountOfHome('/h/.codex-team', ports)).toBe('team');
    for (const same of ['/h/.codex-team/', '~/.codex-team', ' ~/x/../.codex-team/ ']) expect(codexAccountOfHome(same, ports)).toBe('team');
    expect(codexAccountOfHome('/h/.codex', ports)).toBeNull();
  });
});

describe('CODEX-CLI-GETS-ONLY-NAMED-ELANOUS-VALUES', () => {
  test('keeps customer values and only the policy-owned key plus named Elanous values', () => {
    const env = customerCliEnv({
      OPENAI_API_KEY: 'openai-own',
      ANTHROPIC_API_KEY: 'anthropic-other',
      OPENROUTER_API_KEY: 'router-other',
      GITHUB_TOKEN: 'github-customer',
      AWS_ACCESS_KEY_ID: 'aws-customer',
      HTTPS_PROXY: 'http://proxy.customer.invalid',
      ELANOUS_CODEX_ACCOUNT: 'team',
      ELANOUS_CODEX_TURN_MAX_MS: '1000',
      ELANOUS_NEW_CONTROL: 'must-not-escape',
      ELANOUS_SECRET_TOKEN: 'must-not-escape',
      elanous_new_control: 'must-not-escape', anthropic_api_key: 'must-not-escape',
    }, 'codex');

    expect(env).toEqual({
      GITHUB_TOKEN: 'github-customer',
      AWS_ACCESS_KEY_ID: 'aws-customer',
      HTTPS_PROXY: 'http://proxy.customer.invalid',
    });
  });

  test('Codex production start passes the filtered env as a complete child env', async () => {
    let spawned: { env?: Record<string, string>; inheritParentEnv?: boolean } | undefined;
    const client = new Proxy({}, { get: (_target, key) => key === 'request'
      ? async () => ({ capabilities: {}, serverInfo: {} })
      : key === 'then' ? undefined : () => {} });
    const child = { on: () => child, once: () => child, removeListener: () => child, kill: () => true, killed: false, pid: 1 };
    const agent = new CodexAppServerAgent({
      backendId: 'codex-app-server', cwd: tmpdir(),
      env: {
        OPENAI_API_KEY: 'own', ANTHROPIC_API_KEY: 'other', GITHUB_TOKEN: 'customer',
        AWS_SECRET_ACCESS_KEY: 'customer', HTTPS_PROXY: 'http://proxy.invalid',
        ELANOUS_CODEX_ACCOUNT: 'team', ELANOUS_UNRELATED: 'no',
      },
      idleTimeoutMs: 0,
      _spawnFactory: (opts) => { spawned = opts; return { client, child } as never; },
      _threadIndexForTesting: { put() {}, get: () => null, touch: () => null, list: () => [] } as never,
    });
    await agent.start();
    await agent.stop();
    expect(spawned?.inheritParentEnv).toBe(false);
    expect(spawned?.env).toMatchObject({
      GITHUB_TOKEN: 'customer', AWS_SECRET_ACCESS_KEY: 'customer',
      HTTPS_PROXY: 'http://proxy.invalid',
      CODEX_HOME: expect.any(String), PATH: process.env.PATH,
    });
    expect(spawned?.env).not.toHaveProperty('OPENAI_API_KEY');
    expect(spawned?.env).not.toHaveProperty('ELANOUS_CODEX_ACCOUNT');
    expect(spawned?.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(spawned?.env).not.toHaveProperty('ELANOUS_UNRELATED');
  });
});
