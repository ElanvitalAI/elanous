import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bridgeCoreTurnToAcp } from '../../../acp/core-turn-bridge.js';
import type { AcpTurnContext } from '../../../acp/server.js';
import { _resetKeyCacheForTests } from '../../../config.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { defaultMsgStorePath, MsgStore } from '../../../msg/msg-store.js';
import { buildMsgPostTool, dispatchMsgPost } from '../../../skills/tools/ops-ledger.js';
import { resetUserConfig } from '../../../user-config/reader.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

function sseToolTurn(toolCallId: string, name: string, args: Record<string, unknown>): Response {
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: toolCallId, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n',
  ];
  return new Response(chunks.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function sseTextTurn(text: string): Response {
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: null }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
    'data: [DONE]\n\n',
  ];
  return new Response(chunks.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-46807-2',
  title: 'Native non-web ACP callers preserve MsgPost and their original seat sender while web ACP callers stay audience-gated',
  async run(ctx) {
    const simConfigDir = join(ctx.universeRoot, 'config');
    const simStateDir = join(ctx.universeRoot, 'state');
    mkdirSync(simConfigDir, { recursive: true });
    mkdirSync(simStateDir, { recursive: true });

    const seenToolNames: string[] = [];
    let callIndex = 0;
    const server = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const body = await req.json() as { tools?: Array<{ function?: { name?: string } }> };
        if (callIndex === 0) {
          for (const t of body.tools ?? []) {
            if (t.function?.name) seenToolNames.push(t.function.name);
          }
          callIndex += 1;
          return sseToolTurn('call_native_msg', 'MsgPost', { from: 'TC', to: 'MK', body: 'native-seat-mail' });
        }
        return sseTextTurn('sent');
      },
    });
    const fakeBaseUrl = `http://127.0.0.1:${server.port}/v1`;
    writeFileSync(join(simConfigDir, 'config.json'), JSON.stringify({
      llm: { provider: 'local', model: 'llama3', baseUrl: fakeBaseUrl, fallbackChain: [] },
      chat: { autoCompact: { enabled: false } },
      tools: { deferred: { mode: 'off' } },
    }));

    const prevConfigDir = getElanousConfigDirOverride();
    const prevConfigSource = getElanousConfigDirOverrideSource();
    const prevStateDir = process.env.ELANOUS_STATE_DIR;
    const prevProvider = process.env.ELANOUS_LLM_PROVIDER;
    const prevModel = process.env.ELANOUS_LLM_MODEL;
    const prevMode = process.env.ELANOUS_LLM_MODE;
    const prevLocalUrl = process.env.LOCAL_LLM_URL;
    const prevKeep = process.env.ELANOUS_KEEP_ENV_KEYS;
    const prevTrack = process.env.ELANOUS_TRACK;
    const prevHarness = process.env.ELANOUS_HARNESS_ROLE;

    try {
      setElanousConfigDir(simConfigDir);
      process.env.ELANOUS_STATE_DIR = simStateDir;
      process.env.ELANOUS_LLM_PROVIDER = 'local';
      process.env.ELANOUS_LLM_MODEL = 'llama3';
      process.env.ELANOUS_LLM_MODE = 'real';
      process.env.LOCAL_LLM_URL = fakeBaseUrl;
      process.env.ELANOUS_KEEP_ENV_KEYS = '1';
      delete process.env.ELANOUS_TRACK;
      delete process.env.ELANOUS_HARNESS_ROLE;
      _resetKeyCacheForTests();
      resetUserConfig();

      const ledgerDeps = { openStore: () => new MsgStore(defaultMsgStorePath(ctx.universeRoot)) };
      const dispatchedSenders: string[] = [];
      const runTurn = bridgeCoreTurnToAcp({
        getMessages: () => [{ role: 'user', content: 'Send seat mail from TC to MK' }],
        getTools: () => [buildMsgPostTool()],
        dispatchTool: async (name, args) => {
          if (name === 'MsgPost') {
            dispatchedSenders.push(String(args.from ?? ''));
            return dispatchMsgPost(args, ledgerDeps);
          }
          return { output: 'ok' };
        },
      });

      const nativeTurn = {
        sessionId: `corefix-46807-2-native-${ctx.seed}`,
        cwd: ctx.universeRoot,
        userText: 'Send seat mail from TC to MK',
        promptBlocks: [{ type: 'text', text: 'Send seat mail from TC to MK' }],
        isAborted: () => false,
        push: async () => {},
        pushWithMeta: async () => {},
        pushSessionUpdate: async () => {},
        pushToolCall: async () => {},
        pushToolResult: async () => {},
        pushUsage: async () => {},
        requestApproval: async () => 'allow-once' as const,
      } as unknown as AcpTurnContext;

      await runTurn(nativeTurn);

      const store = ledgerDeps.openStore();
      let storedFrom: string | null = null;
      let storedTo: string | null = null;
      let storedBody: string | null = null;
      try {
        const row = store.db.query('SELECT sender, recipient, body FROM msg_messages ORDER BY id DESC LIMIT 1').get() as
          | { sender: string; recipient: string; body: string }
          | undefined;
        if (row) {
          storedFrom = row.sender;
          storedTo = row.recipient;
          storedBody = row.body;
        }
      } finally {
        store.close();
      }

      const observed = {
        nativeToolExposed: seenToolNames.includes('MsgPost'),
        dispatchedSenders,
        storedFrom,
        storedTo,
        storedBody,
      };
      ctx.recorder.event('corefix.46807.2', observed);

      if (!observed.nativeToolExposed || storedFrom !== 'TC' || storedTo !== 'MK' || storedBody !== 'native-seat-mail') {
        return simWorldFailure('corefix-46807-2-native-msgpost-lost', JSON.stringify({
          expected: { nativeToolExposed: true, storedFrom: 'TC', storedTo: 'MK', storedBody: 'native-seat-mail' },
          observed,
        }));
      }
      return { ok: true };
    } finally {
      server.stop(true);
      if (prevConfigDir) setElanousConfigDir(prevConfigDir, prevConfigSource);
      else resetElanousConfigDir();
      if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prevStateDir;
      if (prevProvider === undefined) delete process.env.ELANOUS_LLM_PROVIDER; else process.env.ELANOUS_LLM_PROVIDER = prevProvider;
      if (prevModel === undefined) delete process.env.ELANOUS_LLM_MODEL; else process.env.ELANOUS_LLM_MODEL = prevModel;
      if (prevMode === undefined) delete process.env.ELANOUS_LLM_MODE; else process.env.ELANOUS_LLM_MODE = prevMode;
      if (prevLocalUrl === undefined) delete process.env.LOCAL_LLM_URL; else process.env.LOCAL_LLM_URL = prevLocalUrl;
      if (prevKeep === undefined) delete process.env.ELANOUS_KEEP_ENV_KEYS; else process.env.ELANOUS_KEEP_ENV_KEYS = prevKeep;
      if (prevTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = prevTrack;
      if (prevHarness === undefined) delete process.env.ELANOUS_HARNESS_ROLE; else process.env.ELANOUS_HARNESS_ROLE = prevHarness;
      _resetKeyCacheForTests();
      resetUserConfig();
    }
  },
}];
