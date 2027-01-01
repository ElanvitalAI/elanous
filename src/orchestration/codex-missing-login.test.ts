import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { _resetCodexRotationPinForTesting, _setCodexAccountOutboundSenderForTesting, _setRotationConfigReaderForTesting } from '../oauth/codex-account-store.js';
import { workerScript } from './backends.js';

let root: string;
let config: string | undefined;
const keys = ['HOME', 'CODEX_HOME', 'ELANOUS_CODEX_ACCOUNT', 'ELANOUS_STATE_DIR', 'ELANOUS_LLM_MODE', 'LLM_ACCOUNT_POLICY_PACK', 'LLM_ACCOUNT_POLICY_OVERLAY', 'RESOURCE_FACTS_LEDGER', 'ELANOUS_REMOTE_CODEX_ACCESS_ONLY', 'ELANOUS_REMOTE_CODEX_MIRROR_PATH'] as const;
let saved: Record<string, string | undefined>;
const job = { id: 'example', prompt: 'synthetic prompt', worker: { id: 'example', kind: 'codex', role: 'test' } } as Parameters<typeof workerScript>[0];

beforeEach(() => {
  saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  root = mkdtempSync(join(tmpdir(), 'worker-codex-login-'));
  config = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  Object.assign(process.env, { HOME: root, CODEX_HOME: join(root, 'cli'), ELANOUS_STATE_DIR: root, ELANOUS_LLM_MODE: 'real', LLM_ACCOUNT_POLICY_PACK: join(root, 'absent'), LLM_ACCOUNT_POLICY_OVERLAY: join(root, 'absent-overlay'), RESOURCE_FACTS_LEDGER: join(root, 'ledger') });
  _setRotationConfigReaderForTesting(() => ({}));
  _setCodexAccountOutboundSenderForTesting(() => true);
  _resetCodexRotationPinForTesting();
});
afterEach(() => {
  for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  if (config === undefined) resetElanousConfigDir(); else setElanousConfigDir(config);
  _setRotationConfigReaderForTesting(null);
  _setCodexAccountOutboundSenderForTesting(null);
  _resetCodexRotationPinForTesting();
  rmSync(root, { recursive: true, force: true });
});

test('worker refuses a missing or malformed CLI login before creating a launch script', () => {
  const dir = join(root, 'work');
  for (const content of [null, '{', '{}', '{"tokens":{"access_token":""}}']) {
    if (content !== null) { mkdirSync(join(root, 'cli'), { recursive: true }); writeFileSync(join(root, 'cli', 'auth.json'), content); }
    expect(() => workerScript(job, dir, process.env)).toThrow('Codex is not signed in here');
    expect(existsSync(join(dir, 'example.sh'))).toBe(false);
  }
});

test('worker produces its script when the personal CLI login exists', () => {
  mkdirSync(join(root, 'cli'), { recursive: true });
  writeFileSync(join(root, 'cli', 'auth.json'), JSON.stringify({ tokens: { access_token: 'synthetic' } }));
  const result = workerScript(job, join(root, 'work'), process.env);
  expect(existsSync(result.script)).toBe(true);
});
