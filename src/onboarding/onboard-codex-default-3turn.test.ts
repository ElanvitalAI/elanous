import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../boot/daemon-runtime.js';
import * as coreTurnModule from '../core-turn/run-core-turn.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { lookupLlmTierSpec } from '../model-tier/index.js';
import { handlePromptStreamPost } from '../nexus/api/meta-api.js';
import { saveTokens } from '../oauth/store.js';
import { inspectActiveProvider } from '../provider-summary.js';
import {
  buildUserConfig,
  MODEL_ROLES,
  reloadUserConfig,
  saveUserConfig,
  setUserConfigOverlay,
} from '../user-config.js';
import { runFirstRun } from './first-run.js';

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
  const dir = mkdtempSync(join(tmpdir(), 'onboard-codex-3turn-'));
  const configPath = join(dir, 'config.json');
  const authPath = join(dir, 'auth.json');
  const prior = {
    stateDir: process.env.ELANOUS_STATE_DIR,
    stateSource: process.env.ELANOUS_STATE_DIR_SOURCE,
    llmProvider: process.env.ELANOUS_LLM_PROVIDER,
    llmModel: process.env.ELANOUS_LLM_MODEL,
  };
  process.env.ELANOUS_STATE_DIR = dir;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  delete process.env.ELANOUS_LLM_PROVIDER;
  delete process.env.ELANOUS_LLM_MODEL;
  setUserConfigOverlay(null);
  setElanousConfigDir(dir);
  reloadUserConfig();
  return {
    dir,
    configPath,
    authPath,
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
      reloadUserConfig();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

afterEach(() => {
  mock.restore();
});

describe('ONBOARD-CODEX-DEFAULT-3TURN-LIVE (code + synthetic Next/PWA 3-turn E4)', () => {
  test('empty config -> onboarding Codex CLI login -> default Codex model wired into 3 consecutive Next/PWA chat turns with 0 errors', async () => {
    const env = makeIsolatedEnv();
    try {
      const expectedModel = lookupLlmTierSpec('openai-codex', 'balanced').model;
      const initialCfg = buildUserConfig(env.configPath);
      expect(initialCfg.llm.provider).toBe('auto');
      expect(initialCfg.llm.model).toBeUndefined();

      const firstRunResult = await runFirstRun({
        path: env.configPath,
        config: initialCfg,
        isTTY: true,
        detectProviders: async () => [],
        setupWhenNoProvider: async () => {
          saveTokens(
            'openai-codex',
            {
              accessToken: 'synthetic-codex-access-token',
              refreshToken: 'synthetic-codex-refresh-token',
              expiresAt: Date.now() + 60 * 60_000,
              tokenType: 'Bearer',
            },
            { authMode: 'chatgpt', mirrorCodex: false },
            env.authPath,
          );
          return 'openai-codex';
        },
        print: () => {},
      });
      expect(firstRunResult).toEqual({ outcome: 'ready', provider: 'openai-codex', inputs: 1 });

      const saved = buildUserConfig(env.configPath);
      expect(saved.onboarding.ready).toBe(true);
      expect(saved.llm.provider).toBe('openai-codex');
      expect(saved.llm.model).toBeUndefined();
      for (const role of MODEL_ROLES) {
        expect(saved.roleLlm?.[role]?.provider).toBe('openai-codex');
      }

      reloadUserConfig();
      const active = inspectActiveProvider();
      expect(active.provider).toBe('openai-codex');
      expect(active.model).toBe(expectedModel);
      expect(active.auth).toBe('oauth');

      const replies = [
        'Turn 1 reply: noted.',
        'Turn 2 reply: following up in the same session.',
        'Turn 3 reply: third consecutive turn complete.',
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

      const sessionId = 'onboard-codex-3turn-session';
      const history = new DaemonSessionHistory();
      const userInputs = [
        'Turn 1: verify default Codex model connection.',
        'Turn 2: continue in the same Next/PWA chat session.',
        'Turn 3: confirm third consecutive turn with zero errors.',
      ];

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
          provider: 'openai-codex',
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
      expect(receipt.every((row) => row.errors === 0 && row.provider === 'openai-codex' && row.model === expectedModel)).toBe(true);
      const timestamps = receipt.map((row) => Date.parse(row.utc));
      expect(timestamps.every((ts) => Number.isFinite(ts))).toBe(true);
      expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b));
      expect(observedMessageCounts).toEqual([1, 3, 5]);
      const storedTurns = history.get(sessionId);
      expect(storedTurns).toHaveLength(6);
      expect(storedTurns.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(userInputs);
      expect(storedTurns.filter((m) => m.role === 'assistant').map((m) => m.content)).toEqual(replies);
    } finally {
      env.cleanup();
    }
  });

  test('in-place Codex CLI login clears stale incompatible model and apiKey even when llm.provider was already openai-codex', async () => {
    const env = makeIsolatedEnv();
    try {
      const expectedModel = lookupLlmTierSpec('openai-codex', 'balanced').model;
      const seeded = buildUserConfig(env.configPath);
      saveUserConfig({
        ...seeded,
        llm: {
          ...seeded.llm,
          provider: 'openai-codex',
          model: 'grok-4.6',
          apiKey: 'stale-foreign-key',
          baseUrl: 'https://stale.example.invalid',
        },
      }, env.configPath);

      const loaded = buildUserConfig(env.configPath);
      const result = await runFirstRun({
        path: env.configPath,
        config: {
          ...loaded,
          llm: { ...loaded.llm, apiKey: undefined },
        },
        isTTY: true,
        detectProviders: async () => [],
        setupWhenNoProvider: async () => {
          saveTokens(
            'openai-codex',
            {
              accessToken: 'synthetic-codex-access-token',
              refreshToken: 'synthetic-codex-refresh-token',
              expiresAt: Date.now() + 60 * 60_000,
              tokenType: 'Bearer',
            },
            { authMode: 'chatgpt', mirrorCodex: false },
            env.authPath,
          );
          return 'openai-codex';
        },
        print: () => {},
      });
      expect(result).toEqual({ outcome: 'ready', provider: 'openai-codex', inputs: 1 });

      reloadUserConfig();
      const saved = buildUserConfig(env.configPath);
      expect(saved.llm.provider).toBe('openai-codex');
      expect(saved.llm.model).toBeUndefined();
      expect(saved.llm.apiKey).toBeUndefined();
      expect(saved.llm.baseUrl).toBeUndefined();
      expect(inspectActiveProvider(saved)).toMatchObject({
        provider: 'openai-codex',
        model: expectedModel,
        auth: 'oauth',
      });
    } finally {
      env.cleanup();
    }
  });
});
