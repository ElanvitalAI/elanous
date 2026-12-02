import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../boot/daemon-runtime.js';
import * as coreTurnModule from '../core-turn/run-core-turn.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { handlePromptStreamPost } from '../nexus/api/meta-api.js';
import { inspectActiveProvider } from '../provider-summary.js';
import {
  buildUserConfig,
  MODEL_ROLES,
  reloadUserConfig,
  setUserConfigOverlay,
} from '../user-config.js';
import { runFirstRun } from './first-run.js';
import {
  OPENROUTER_MODEL_PICKS,
  promptOpenRouterModel,
  SOLAR_DEMO_CHAT_MODEL,
} from './openrouter-model-picker.js';

interface SseEvent {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

async function drainSse(res: Response): Promise<SseEvent[]> {
  const text = await res.text();
  return text
    .trim()
    .split('\n\n')
    .filter(Boolean)
    .map((block) => {
      const event = block.match(/^event: (.+)$/m)?.[1] ?? '';
      const rawData = block.match(/^data: (.+)$/m)?.[1] ?? '{}';
      return { event, data: JSON.parse(rawData) as Record<string, unknown> };
    });
}

function makeIsolatedEnv() {
  const dir = mkdtempSync(join(tmpdir(), 'onboard-openrouter-solar-3turn-'));
  const configPath = join(dir, 'config.json');
  const prior = {
    stateDir: process.env.ELANOUS_STATE_DIR,
    stateSource: process.env.ELANOUS_STATE_DIR_SOURCE,
    llmProvider: process.env.ELANOUS_LLM_PROVIDER,
    llmModel: process.env.ELANOUS_LLM_MODEL,
    openRouterKey: process.env.OPENROUTER_API_KEY,
  };
  process.env.ELANOUS_STATE_DIR = dir;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  delete process.env.ELANOUS_LLM_PROVIDER;
  delete process.env.ELANOUS_LLM_MODEL;
  delete process.env.OPENROUTER_API_KEY;
  setUserConfigOverlay(null);
  setElanousConfigDir(dir);
  reloadUserConfig();
  return {
    dir,
    configPath,
    cleanup() {
      setUserConfigOverlay(null);
      resetElanousConfigDir();
      if (prior.stateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prior.stateDir;
      if (prior.stateSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
      else process.env.ELANOUS_STATE_DIR_SOURCE = prior.stateSource;
      if (prior.llmProvider === undefined) delete process.env.ELANOUS_LLM_PROVIDER;
      else process.env.ELANOUS_LLM_PROVIDER = prior.llmProvider;
      if (prior.llmModel === undefined) delete process.env.ELANOUS_LLM_MODEL;
      else process.env.ELANOUS_LLM_MODEL = prior.llmModel;
      if (prior.openRouterKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prior.openRouterKey;
      reloadUserConfig();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function runThreeTurnNextPwaReceipt(sessionId: string, expectedModel: string) {
  const replies = [
    'Solar turn 1 reply: session initialized.',
    'Solar turn 2 reply: context carried forward.',
    'Solar turn 3 reply: third consecutive turn verified.',
  ];
  const userInputs = [
    'Turn 1: verify OpenRouter Upstage Solar model binding.',
    'Turn 2: continue on the same Next/PWA chat session.',
    'Turn 3: confirm model ID and zero errors across 3 turns.',
  ];
  let turnIndex = 0;
  const observedMessageCounts: number[] = [];
  spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
    observedMessageCounts.push(ctx.messages.filter((m) => m.role === 'user' || m.role === 'assistant').length);
    const finalText = replies[turnIndex++] ?? 'unexpected';
    ctx.callbacks?.onText?.(finalText, finalText);
    ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: finalText }]);
    return { stopReason: 'end_turn', finalText };
  });

  const history = new DaemonSessionHistory();
  const receipt: Array<{
    turn: number;
    utc: string;
    userText: string;
    assistantText: string;
    provider: unknown;
    model: unknown;
    stopReason: unknown;
    errors: number;
  }> = [];

  for (let i = 0; i < userInputs.length; i += 1) {
    const res = await handlePromptStreamPost(
      new Request('http://test/v1/prompt/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, userText: userInputs[i] }),
      }),
      { noAuth: true, history },
    );
    expect(res.status).toBe(200);
    const events = await drainSse(res);
    const errorEvents = events.filter((e) => e.event === 'error');
    const turnEnd = events.find((e) => e.event === 'turn-end')?.data;
    expect(errorEvents).toHaveLength(0);
    expect(turnEnd).toEqual({
      sessionId,
      text: replies[i],
      stopReason: 'end_turn',
      provider: 'openrouter',
      model: expectedModel,
    });
    receipt.push({
      turn: i + 1,
      utc: new Date().toISOString(),
      userText: userInputs[i]!,
      assistantText: String(turnEnd?.text ?? ''),
      provider: turnEnd?.provider,
      model: turnEnd?.model,
      stopReason: turnEnd?.stopReason,
      errors: errorEvents.length,
    });
  }

  expect(receipt).toHaveLength(3);
  expect(receipt.every((row) => row.errors === 0 && row.provider === 'openrouter' && row.model === expectedModel)).toBe(true);
  const timestamps = receipt.map((row) => Date.parse(row.utc));
  expect(timestamps.every((ts) => Number.isFinite(ts))).toBe(true);
  expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
  expect(observedMessageCounts).toEqual([1, 3, 5]);
  const stored = history.get(sessionId);
  expect(stored).toHaveLength(6);
  expect(stored.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(userInputs);
  expect(stored.filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual(replies);
  return receipt;
}

afterEach(() => {
  mock.restore();
});

describe('ONBOARD-OPENROUTER-UPSTAGE-SOLAR-3TURN-LIVE (code + synthetic Next/PWA 3-turn E4)', () => {
  test('empty config -> onboarding OpenRouter Solar Pro 4 -> 3 consecutive Next/PWA turns record openrouter/upstage/solar-pro4 with 0 errors', async () => {
    const env = makeIsolatedEnv();
    try {
      const initialCfg = buildUserConfig(env.configPath);
      expect(initialCfg.llm.provider).toBe('auto');
      expect(initialCfg.llm.model).toBeUndefined();

      const firstRunResult = await runFirstRun({
        path: env.configPath,
        config: initialCfg,
        isTTY: true,
        detectProviders: async () => [],
        setupWhenNoProvider: async () => {
          process.env.OPENROUTER_API_KEY = 'sk-or-synthetic-solar-pro4';
          return { provider: 'openrouter', model: SOLAR_DEMO_CHAT_MODEL, solar: false };
        },
        print: () => {},
      });
      expect(firstRunResult).toEqual({ outcome: 'ready', provider: 'openrouter', inputs: 1 });

      const saved = buildUserConfig(env.configPath);
      expect(saved.onboarding.ready).toBe(true);
      expect(saved.llm.provider).toBe('openrouter');
      expect(saved.llm.model).toBe('openrouter/upstage/solar-pro4');
      for (const role of MODEL_ROLES) {
        expect(saved.roleLlm?.[role]).toEqual({ provider: 'openrouter', model: 'openrouter/upstage/solar-pro4' });
      }

      reloadUserConfig();
      const active = inspectActiveProvider();
      expect(active).toMatchObject({
        provider: 'openrouter',
        model: 'openrouter/upstage/solar-pro4',
        auth: 'apikey',
      });

      await runThreeTurnNextPwaReceipt('onboard-solar-pro4-3turn-session', 'openrouter/upstage/solar-pro4');
    } finally {
      env.cleanup();
    }
  });

  test('empty config -> OpenRouter key setup + Solar demo preset -> Pro 4 chat 3-turn receipt + Mini 4 light roles', async () => {
    const env = makeIsolatedEnv();
    try {
      const secrets = new Map<string, string>();
      const initialCfg = buildUserConfig(env.configPath);

      const firstRunResult = await runFirstRun({
        path: env.configPath,
        config: initialCfg,
        isTTY: true,
        detectProviders: async () => [],
        chooseProvider: async () => 'openrouter',
        promptSecret: async () => 'sk-or-synthetic-solar-demo',
        getSecretAsync: async (id) => secrets.get(id),
        setSecretAsync: async (id, value) => {
          secrets.set(id, value);
          process.env.OPENROUTER_API_KEY = value;
        },
        probeKey: async () => ({ success: true, durationMs: 1, model: SOLAR_DEMO_CHAT_MODEL }),
        chooseOpenRouterModel: (current) =>
          promptOpenRouterModel(async () => String(OPENROUTER_MODEL_PICKS.length + 1), () => {}, current, 'en'),
        print: () => {},
      });
      expect(firstRunResult).toEqual({ outcome: 'ready', provider: 'openrouter', inputs: 1 });

      const saved = buildUserConfig(env.configPath);
      expect(saved.onboarding.ready).toBe(true);
      expect(saved.llm.provider).toBe('openrouter');
      expect(saved.llm.model).toBe('openrouter/upstage/solar-pro4');
      expect(saved.llm.apiKey).toBeUndefined();
      expect(saved.roleLlm?.implement).toEqual({ provider: 'openrouter', model: 'openrouter/upstage/solar-pro4' });
      expect(saved.roleLlm?.classify).toEqual({ provider: 'openrouter', model: 'openrouter/upstage/solar-mini4' });

      reloadUserConfig();
      expect(inspectActiveProvider()).toMatchObject({
        provider: 'openrouter',
        model: 'openrouter/upstage/solar-pro4',
        auth: 'apikey',
      });

      await runThreeTurnNextPwaReceipt('onboard-solar-demo-3turn-session', 'openrouter/upstage/solar-pro4');
    } finally {
      env.cleanup();
    }
  });

  test('explicit Solar Mini 4 onboarding pick propagates openrouter/upstage/solar-mini4 across all 3 Next/PWA turns', async () => {
    const env = makeIsolatedEnv();
    try {
      const miniIndex = OPENROUTER_MODEL_PICKS.findIndex((item) => item.id === 'upstage/solar-mini4');
      expect(miniIndex !== -1).toBe(true);
      const secrets = new Map<string, string>();
      const initialCfg = buildUserConfig(env.configPath);

      const firstRunResult = await runFirstRun({
        path: env.configPath,
        config: initialCfg,
        isTTY: true,
        detectProviders: async () => [],
        chooseProvider: async () => 'openrouter',
        promptSecret: async () => 'sk-or-synthetic-solar-mini4',
        getSecretAsync: async (id) => secrets.get(id),
        setSecretAsync: async (id, value) => {
          secrets.set(id, value);
          process.env.OPENROUTER_API_KEY = value;
        },
        probeKey: async () => ({ success: true, durationMs: 1, model: 'openrouter/upstage/solar-mini4' }),
        chooseOpenRouterModel: (current) =>
          promptOpenRouterModel(async () => String(miniIndex + 1), () => {}, current, 'en'),
        print: () => {},
      });
      expect(firstRunResult).toEqual({ outcome: 'ready', provider: 'openrouter', inputs: 1 });

      const saved = buildUserConfig(env.configPath);
      expect(saved.llm.provider).toBe('openrouter');
      expect(saved.llm.model).toBe('openrouter/upstage/solar-mini4');

      reloadUserConfig();
      expect(inspectActiveProvider()).toMatchObject({
        provider: 'openrouter',
        model: 'openrouter/upstage/solar-mini4',
        auth: 'apikey',
      });

      await runThreeTurnNextPwaReceipt('onboard-solar-mini4-3turn-session', 'openrouter/upstage/solar-mini4');
    } finally {
      env.cleanup();
    }
  });
});
