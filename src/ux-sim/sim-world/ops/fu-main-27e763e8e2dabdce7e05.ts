// FU-MAIN-27E763E8E2DABDCE7E05 — Goal-loop armed 401 auth rejection throws CoreTurnAuthRejectedError instead of completing
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bridgeCoreTurnToAcp } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { CoreTurnAuthRejectedError } from '../../../core-turn/auth-rejected-notice.js';
import { resetUserConfig } from '../../../user-config/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const EXPECTED_NOTICE_PREFIX = '⚠ 모델 공급자가 인증을 거절(401) → 다시 로그인하거나 계정 확인(eln usage)';
const FAKE_BASE_URL = 'http://127.0.0.1:18401/v1';

const ENV_KEYS = [
  'HOME',
  'ELANOUS_HARNESS_ROLE',
  'ELANOUS_LLM_MODE',
  'ELANOUS_LLM_PROVIDER',
  'ELANOUS_LLM_MODEL',
  'ELANOUS_BRAIN_RELAY_URL',
  'ELANOUS_BRAIN_RELAY_FALLBACK_MODEL',
  'ELANOUS_CONFIG_DIR',
  'ELANOUS_STATE_DIR',
  'ELANOUS_KEEP_ENV_KEYS',
  'LOCAL_LLM_URL',
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-27E763E8E2DABDCE7E05',
    title: 'Goal-loop armed 401 auth rejection throws CoreTurnAuthRejectedError instead of completing',
    async run(ctx) {
      let serverHits = 0;
      const realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.startsWith(FAKE_BASE_URL)) {
          serverHits += 1;
          return new Response(
            JSON.stringify({ error: { message: 'LLM API 401: invalid or expired credential' } }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          );
        }
        return realFetch(input, init);
      }) as typeof fetch;

      const savedEnv = new Map<string, string | undefined>(
        ENV_KEYS.map((key) => [key, process.env[key]]),
      );

      try {
        const simHome = join(ctx.universeRoot, 'home');
        const simConfigDir = join(ctx.universeRoot, 'config');
        const simStateDir = join(ctx.universeRoot, 'state');
        mkdirSync(simHome, { recursive: true });
        mkdirSync(simConfigDir, { recursive: true });
        mkdirSync(simStateDir, { recursive: true });
        writeFileSync(
          join(simConfigDir, 'config.json'),
          JSON.stringify({
            llm: {
              provider: 'local',
              model: 'llama3',
              baseUrl: FAKE_BASE_URL,
              fallbackChain: [],
            },
            chat: { autoCompact: { enabled: false } },
            tools: { deferred: { mode: 'off' } },
          }),
        );
        process.env.HOME = simHome;
        process.env.ELANOUS_CONFIG_DIR = simConfigDir;
        process.env.ELANOUS_STATE_DIR = simStateDir;
        process.env.ELANOUS_HARNESS_ROLE = 'executor';
        process.env.ELANOUS_LLM_MODE = 'real';
        process.env.ELANOUS_LLM_PROVIDER = 'local';
        process.env.ELANOUS_LLM_MODEL = 'llama3';
        process.env.ELANOUS_KEEP_ENV_KEYS = '1';
        delete process.env.ELANOUS_BRAIN_RELAY_URL;
        delete process.env.ELANOUS_BRAIN_RELAY_FALLBACK_MODEL;
        process.env.LOCAL_LLM_URL = FAKE_BASE_URL;
        _resetKeyCacheForTests();
        resetUserConfig();

        const runTurn = bridgeCoreTurnToAcp({
          getMessages: () => [{ role: 'user', content: 'fix it' }],
          getTools: () => [],
          dispatchTool: async () => ({ output: 'ok' }),
        });

        const turn = {
          sessionId: 'sim-fu-main-27e763e8e2dabdce7e05',
          cwd: ctx.universeRoot,
          userText: 'fix it',
          promptBlocks: [{ type: 'text', text: 'fix it' }],
          isAborted: () => false,
          push: async () => {},
          pushWithMeta: async () => {},
          pushSessionUpdate: async () => {},
          pushToolCall: async () => {},
          pushToolResult: async () => {},
          pushUsage: async () => {},
          requestApproval: async () => 'allow-once' as const,
        } as unknown as AcpTurnContext;

        const caught = await runTurn(turn).then(
          () => null,
          (err: unknown) => err,
        );

        ctx.recorder.event('goal-loop-401', {
          serverHits,
          threw: caught instanceof Error,
          errorName: caught instanceof Error ? caught.name : null,
          isCoreTurnAuthRejectedError: caught instanceof CoreTurnAuthRejectedError,
          message: caught instanceof Error ? caught.message : null,
        });
        ctx.recorder.event('simkit.metric', {
          tasks: 1,
          completed: caught instanceof CoreTurnAuthRejectedError ? 1 : 0,
          calls: serverHits,
        });

        if (serverHits < 1) {
          return simWorldFailure(`serverHits=${serverHits}`, 'Expected fake 401 LLM device to be called at least once');
        }
        if (!(caught instanceof CoreTurnAuthRejectedError)) {
          return simWorldFailure(
            String(caught),
            'Expected goal-loop armed 401 to throw CoreTurnAuthRejectedError instead of completing',
          );
        }
        if (!caught.message.startsWith(EXPECTED_NOTICE_PREFIX)) {
          return simWorldFailure(
            caught.message,
            `Expected error message to start with "${EXPECTED_NOTICE_PREFIX}"`,
          );
        }
        if (caught.message.includes('\n')) {
          return simWorldFailure(caught.message, 'Expected single-line prescription message without newlines');
        }

        return { ok: true };
      } finally {
        globalThis.fetch = realFetch;
        for (const [key, prev] of savedEnv) {
          if (prev === undefined) delete process.env[key];
          else process.env[key] = prev;
        }
        _resetKeyCacheForTests();
        resetUserConfig();
      }
    },
  },
];
