// SIM-RUN-NO-ACCOUNT-ROTATION (0.4.3 P1) — sim / test-universe runs use fake providers only:
//   - 0 real Codex account rotation calls, 0 «Codex account rotated» alerts, 0 operational account state mutations
//   - fake provider read/write failures fail closed (never bypass to real Codex provider or rotation)
//   - concurrent sim runs + restart keep 0 real rotation calls and 0 operational state mutations
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeQuotaSignal } from '../budget/codex-reset-credit-state.js';
import { testProcessSignal } from '../instance/test-write-guard.js';
import { codexOAuthAvailable, streamLLM } from '../llm.js';
import { resetTestFakeLlmScript } from '../ux-sim/fake-llm.js';
import { saveTokens } from './store.js';
import { shouldPreferHostCodexMirror } from './codex-owner-mirror.js';
import {
  _resetCodexRotationPinForTesting,
  _setCodexAccountOutboundSenderForTesting,
  _setRotationConfigReaderForTesting,
  autoConsumeCodexResetCredit,
  isSimUniverseAccountRotationBlocked,
  resolveCodexAccountForRun,
} from './codex-account-store.js';

const ENV_KEYS = [
  'ELANOUS_STATE_DIR',
  'ELANOUS_SIM_UNIVERSE',
  'ELANOUS_UX_SIM_RUN_ID',
  'ELANOUS_LLM_MODE',
  'ELANOUS_TEST_FAKE_LLM',
  'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER',
  'ELANOUS_TEST_FAKE_LLM_RESPONSE',
  'ELANOUS_TEST_FAKE_LLM_CAPTURE',
  'ELANOUS_TEST_FAKE_LLM_SCRIPT',
  'ELANOUS_CODEX_ACCOUNT',
  'ELANOUS_RUN_ID',
  'CODEX_HOME',
] as const;

let savedEnv: Record<string, string | undefined> = {};
const temps: string[] = [];

function hashFileIfExists(path: string): string | null {
  if (!existsSync(path)) return null;
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function setupOperationalAccountFixture(label: string) {
  const root = mkdtempSync(join(tmpdir(), label));
  temps.push(root);
  const storePath = join(root, 'auth.json');
  const counterPath = join(root, 'budget', 'codex-credit-spend-alert.json');
  const resetCounterPath = join(root, 'budget', 'codex-reset-auto-consume.json');
  const defaultHome = join(root, 'codex-default');
  const alphaHome = join(root, 'codex-alpha');
  mkdirSync(defaultHome, { recursive: true });
  mkdirSync(alphaHome, { recursive: true });
  process.env.ELANOUS_STATE_DIR = root;
  process.env.CODEX_HOME = defaultHome;

  const tokens = { accessToken: 'tok-access', refreshToken: 'tok-refresh', expiresAt: Date.now() + 3_600_000 };
  saveTokens('openai-codex', tokens, { authMode: 'chatgpt', codexHome: defaultHome, mirrorCodex: false }, storePath);
  saveTokens('openai-codex:acct-alpha', tokens, { authMode: 'chatgpt', codexHome: alphaHome, mirrorCodex: false }, storePath);

  // Inject exhausted default (100% reached) + healthy secondary account (0%) — the exact rotation trigger condition.
  writeQuotaSignal('rate_limit_reached', 100, defaultHome); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
  writeQuotaSignal(undefined, 0, alphaHome); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

  _setRotationConfigReaderForTesting(() => ({
    llm: {
      codexAccountRotation: true,
      codexAccountAlerts: true,
      codexResetAutoConsumePerDay: 1,
    },
  }));

  const snapshotState = () => ({
    authHash: hashFileIfExists(storePath),
    creditCounterHash: hashFileIfExists(counterPath),
    resetCounterHash: hashFileIfExists(resetCounterPath),
  });

  return { root, storePath, counterPath, resetCounterPath, defaultHome, alphaHome, snapshotState };
}

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  _resetCodexRotationPinForTesting();
});

afterEach(() => {
  _resetCodexRotationPinForTesting();
  resetTestFakeLlmScript();
  _setRotationConfigReaderForTesting(null);
  _setCodexAccountOutboundSenderForTesting(null);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('SIM-RUN-NO-ACCOUNT-ROTATION', () => {
  test('sim universe blocks real Codex rotation, host mirror preference, reset-credit consume, and «Codex account rotated» alerts', async () => {
    const fx = setupOperationalAccountFixture('sim-no-rot-');
    const before = fx.snapshotState();
    const sentAlerts: Array<{ text: string; kind?: string }> = [];
    _setCodexAccountOutboundSenderForTesting((text, kind) => {
      sentAlerts.push({ text, kind });
      return true;
    });

    process.env.ELANOUS_SIM_UNIVERSE = '1';
    process.env.ELANOUS_TEST_FAKE_LLM = '1';
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'SIM_FAKE_OK';
    const capturePath = join(fx.root, 'fake-capture.jsonl');
    process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE = capturePath;

    expect(isSimUniverseAccountRotationBlocked(process.env)).toBe(true);
    expect(shouldPreferHostCodexMirror()).toBe(false);
    // Exact MK #39511 mbp trigger path: repeated codexOAuthAvailable() probes must NOT rotate or alert.
    expect(codexOAuthAvailable()).toBe(false);
    expect(codexOAuthAvailable()).toBe(false);

    // Direct rotation resolution under exhausted-default + healthy-alpha condition stays on default without rotating.
    const resolved = resolveCodexAccountForRun(process.env, { storePath: fx.storePath, counterPath: fx.counterPath });
    expect(resolved.name).toBe('default');
    expect(resolved.source).not.toBe('rotated');

    // Auto-consume reset credit is also blocked in sim universe even if real consume/list were supplied.
    let consumeCalls = 0;
    const consumeResult = await autoConsumeCodexResetCredit({
      storePath: fx.storePath,
      counterPath: fx.resetCounterPath,
      env: process.env,
      list: async () => ({ ok: true, value: { credits: [] } } as never),
      consume: async () => { consumeCalls += 1; return { ok: true, value: {} } as never; },
    });
    expect(consumeResult.consumed).toBe(false);
    expect(consumeCalls).toBe(0);

    // Actual LLM call goes ONLY to test-fake-llm and writes capture file.
    const seenProviders: string[] = [];
    const reply = await streamLLM([{ role: 'user', content: 'sim prompt' }], () => {}, {
      onResolvedProvider: (provider) => { seenProviders.push(provider); },
    });
    expect(reply).toBe('SIM_FAKE_OK');
    expect(seenProviders).toEqual(['test-fake-llm']);
    expect(existsSync(capturePath)).toBe(true);
    expect(readFileSync(capturePath, 'utf8')).toContain('sim prompt');

    // 0 «Codex account rotated» alerts and 0 operational account state mutations.
    expect(sentAlerts).toEqual([]);
    expect(fx.snapshotState()).toEqual(before);
  });

  test('testProcessSignal detects CLI sim universe env markers even without NODE_ENV=test', () => {
    expect(testProcessSignal({ ELANOUS_SIM_UNIVERSE: '1' }, '/repo/bin/elanous.mjs')).toBe('ELANOUS_SIM_UNIVERSE=1');
    expect(testProcessSignal({ ELANOUS_UX_SIM_RUN_ID: 'sim-run-42' }, '/repo/bin/elanous.mjs')).toBe('ELANOUS_UX_SIM_RUN_ID');
  });

  test('failure path: fake provider read/write failure fails closed and NEVER bypasses to real Codex rotation', async () => {
    const fx = setupOperationalAccountFixture('sim-no-rot-fail-');
    const before = fx.snapshotState();
    const sentAlerts: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => { sentAlerts.push(text); return true; });

    process.env.ELANOUS_SIM_UNIVERSE = '1';
    process.env.ELANOUS_TEST_FAKE_LLM = '1';
    process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = '1';
    // Inject write failure on fake provider capture path (directory path triggers EISDIR on appendFileSync).
    const dirAsFile = join(fx.root, 'capture-is-a-directory');
    mkdirSync(dirAsFile, { recursive: true });
    process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE = dirAsFile;

    const seenProviders: string[] = [];
    let threwWrite = false;
    try {
      await streamLLM([{ role: 'user', content: 'write-fail' }], () => {}, {
        onResolvedProvider: (provider) => { seenProviders.push(provider); },
      });
    } catch {
      threwWrite = true;
    }
    expect(threwWrite).toBe(true);
    expect(seenProviders).toEqual(['test-fake-llm']);
    expect(sentAlerts).toEqual([]);
    expect(fx.snapshotState()).toEqual(before);

    // Inject fake provider read/execution error via scripted 400codex fault — still must NOT fall back to real provider.
    delete process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE;
    process.env.ELANOUS_TEST_FAKE_LLM_SCRIPT = '400codex';
    seenProviders.length = 0;
    let threwRead = false;
    try {
      await streamLLM([{ role: 'user', content: 'read-fail' }], () => {}, {
        onResolvedProvider: (provider) => { seenProviders.push(provider); },
      });
    } catch {
      threwRead = true;
    }
    expect(threwRead).toBe(true);
    expect(seenProviders).toEqual(['test-fake-llm']);
    expect(sentAlerts).toEqual([]);
    expect(fx.snapshotState()).toEqual(before);
  });

  test('concurrency + restart path: parallel sim runs and post-restart runs trigger 0 real rotations and 0 operational changes', async () => {
    const fx = setupOperationalAccountFixture('sim-no-rot-conc-');
    const before = fx.snapshotState();
    const sentAlerts: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => { sentAlerts.push(text); return true; });

    process.env.ELANOUS_UX_SIM_RUN_ID = 'ux-sim-concurrent-1';
    process.env.ELANOUS_TEST_FAKE_LLM = '1';
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'CONCURRENT_FAKE_OK';

    const runWave = async (prefix: string) => Promise.all(
      [1, 2, 3, 4].map(async (idx) => {
        const env: NodeJS.ProcessEnv = { ...process.env, ELANOUS_RUN_ID: `${prefix}-${idx}` };
        const acct = resolveCodexAccountForRun(env, { storePath: fx.storePath, counterPath: fx.counterPath });
        const providers: string[] = [];
        const reply = await streamLLM([{ role: 'user', content: `${prefix}-${idx}` }], () => {}, {
          onResolvedProvider: (p) => { providers.push(p); },
        });
        return { acct: acct.name, source: acct.source, providers, reply };
      }),
    );

    const wave1 = await runWave('before-restart');
    // Simulate process restart by resetting in-memory rotation pin state.
    _resetCodexRotationPinForTesting();
    const wave2 = await runWave('after-restart');

    for (const row of [...wave1, ...wave2]) {
      expect(row.acct).toBe('default');
      expect(row.source).not.toBe('rotated');
      expect(row.providers).toEqual(['test-fake-llm']);
      expect(row.reply).toBe('CONCURRENT_FAKE_OK');
    }
    expect(sentAlerts).toEqual([]);
    expect(fx.snapshotState()).toEqual(before);
  });

  test('positive control: clearing sim flags with ELANOUS_LLM_MODE=real restores normal rotation', () => {
    const fx = setupOperationalAccountFixture('sim-no-rot-ctrl-');
    const sentAlerts: string[] = [];
    _setCodexAccountOutboundSenderForTesting((text) => { sentAlerts.push(text); return true; });

    process.env.ELANOUS_LLM_MODE = 'real';
    expect(isSimUniverseAccountRotationBlocked(process.env)).toBe(false);
    const resolved = resolveCodexAccountForRun(process.env, { storePath: fx.storePath, counterPath: fx.counterPath });
    expect(resolved.name).toBe('acct-alpha');
    expect(resolved.source).toBe('rotated');
    expect(sentAlerts.some((text) => text.includes('Codex account rotated'))).toBe(true);
  });
});
