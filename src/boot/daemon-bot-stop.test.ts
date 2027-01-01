import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as coreTurn from '../core-turn/run-core-turn.js';
import { botTurnStop } from '../bots/turn-stop.js';
import { clonePreset } from '../persona/presets.js';
import { _resetGlobalPersonaRegistryForTest, reloadGlobalPersonaRegistry } from '../persona/global-registry.js';
import { createSession, loadSession } from '../session/index.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { createDaemonRunTurn, DaemonSessionHistory } from './daemon-runtime.js';
import { runDaemonPromptTurn } from './daemon-prompt-turn.js';
import type { AcpTurnContext } from '../acp/server.js';

test('ACP bot turn aborts and new bot work waits for restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'daemon-bot-stop-'));
  const oldDir = process.env.ELANOUS_PERSONAS_DIR, oldSession = process.env.ELANOUS_SESSION_ROOT;
  const stub = spyOn(coreTurn, 'runCoreTurn');
  try {
    process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
    process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
    setElanousConfigDir(join(root, 'config'));
    const bot = clonePreset('secretary', 'Stop Test').personaId;
    await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
    const session = createSession();
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    let calls = 0;
    stub.mockImplementation(async ctx => {
      calls++; started();
      await new Promise<void>(resolve => ctx.signal!.addEventListener('abort', () => resolve(), { once: true }));
      return { stopReason: 'aborted', finalText: '' };
    });
    const noop = async () => {};
    const turn = { sessionId: session.id, cwd: root, codexArgs: [], userText: 'hello', promptBlocks: [{ type: 'text', text: 'hello' }], promptMeta: { elanous: { pwaPersonaId: bot } }, isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop, requestApproval: async () => 'allow-once' } as AcpTurnContext;
    const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'none', toolCwd: root });
    const pending = run(turn);
    await entered;
    botTurnStop.stop();
    await pending;
    expect(calls).toBe(1);
    expect(loadSession(session.id)?.meta.chatPersonaId).toBe(bot);
    await expect(run(turn)).rejects.toThrow('All bots are stopped');
    expect(calls).toBe(1);
    botTurnStop.start();
    stub.mockImplementation(async () => { calls++; return { stopReason: 'end_turn', finalText: 'ok' }; });
    await run(turn);
    expect(calls).toBe(2);
  } finally {
    botTurnStop.start(); stub.mockRestore(); _resetGlobalPersonaRegistryForTest(); resetElanousConfigDir();
    if (oldDir === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = oldDir;
    if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);

test('REST bot turn aborts and does not restart without a person', async () => {
  const root = mkdtempSync(join(tmpdir(), 'daemon-rest-bot-stop-'));
  const oldDir = process.env.ELANOUS_PERSONAS_DIR;
  const stub = spyOn(coreTurn, 'runCoreTurn');
  try {
    process.env.ELANOUS_PERSONAS_DIR = join(root, 'personas');
    const bot = clonePreset('secretary', 'REST Stop Test').personaId;
    await reloadGlobalPersonaRegistry(process.env.ELANOUS_PERSONAS_DIR);
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    let calls = 0;
    stub.mockImplementation(async ctx => {
      calls++; started();
      await new Promise<void>(resolve => ctx.signal!.addEventListener('abort', () => resolve(), { once: true }));
      return { stopReason: 'aborted', finalText: '' };
    });
    const options = { nobodyToAsk: false as const, history: new DaemonSessionHistory(), request: { sessionId: 'rest-session', userText: 'hello', effectiveSystemPrompt: 'Base', personaId: bot }, dispatchToolErrorMessage: 'unavailable', fastPathEnabled: false } as unknown as Parameters<typeof runDaemonPromptTurn>[0];
    const pending = runDaemonPromptTurn(options);
    await entered;
    botTurnStop.stop();
    await pending;
    await expect(runDaemonPromptTurn(options)).rejects.toThrow('All bots are stopped');
    expect(calls).toBe(1);
    botTurnStop.start();
    stub.mockImplementation(async () => { calls++; return { stopReason: 'end_turn', finalText: 'ok' }; });
    await runDaemonPromptTurn(options);
    expect(calls).toBe(2);
  } finally {
    botTurnStop.start(); stub.mockRestore(); _resetGlobalPersonaRegistryForTest();
    if (oldDir === undefined) delete process.env.ELANOUS_PERSONAS_DIR; else process.env.ELANOUS_PERSONAS_DIR = oldDir;
    rmSync(root, { recursive: true, force: true });
  }
}, 15_000);
