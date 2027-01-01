// DIR-ROUTE-PIN-COORD r1i — every door that opens an automatic turn hands runCoreTurn a machine origin, so the
// 06:57 «resource optimize (hourly)» line (cell APP-BUILD-TOOLS-IN-DAEMON-TURN) forces nothing; a person's line and an
// unknown origin keep main's verdict. Each door runs for real up to runCoreTurn; then the REAL runCoreTurn runs on the
// context that door built. Faked: the model (streamLLMWithTools), the cell ledger port, memory/surface side stores.
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LLMProvider } from '../llm.js';
import * as llm from '../llm.js';
import type { LLMToolSpec } from '../llm/tool-spec.js';
import * as memory from '../memory.js';
import * as surfaceEvents from '../domains/surface-events.js';
import * as userIntent from '../user-intent/index.js';
import * as surfaceModule from '../session-runtime/index.js';
import * as config from '../user-config.js';
import type { CoreTurnContext } from './types.js';
import { withQueueNoticeContext } from '../chat/interjection.js';
import { resolveInternalTurnSubmitIntent } from '../tui/input/internal-turn.js';
import { writeInputSourceMeta } from '../acp/input-source-meta.js';
import type { AcpTurnContext } from '../acp/server.js';
import { DaemonSessionHistory } from '../boot/daemon-runtime.js';

const coreTurnModule = await import('./run-core-turn.js');
const realRunCoreTurn = coreTurnModule.runCoreTurn;
const { runTurn } = await import('../session/chat.js');
const { bridgeCoreTurnToAcp } = await import('../acp/core-turn-bridge.js');
const { runDaemonPromptTurn } = await import('../boot/daemon-prompt-turn.js');

const AUTO_TURN = '[scheduled] resource optimize (hourly) — RX 행 APP-BUILD-TOOLS-IN-DAEMON-TURN 처리';
const LEDGER = (ids: readonly string[]): ReadonlySet<string> => new Set(ids.filter((id) => id === 'APP-BUILD-TOOLS-IN-DAEMON-TURN' || id === 'WEB-APP'));
const plain = (name: string): LLMToolSpec => ({ name, description: name, parameters: { type: 'object', properties: {} } });
const appBuild: LLMToolSpec = {
  name: 'app_build', description: 'Build a new application.', parameters: { type: 'object', properties: { ask: { type: 'string' } }, required: ['ask'] },
  pluginId: 'elanous-app-build', handlerRef: 'graph:app-build', allowedGraphIds: ['app-build'],
  route: { triggers: ['앱 만들어'], examples: [], sideEffects: 'mutating', risk: 'high', cost: 'spends-llm', requiresConfirm: true },
};
const TOOLS = [plain('Bash'), appBuild];

interface Seen { door: string; origin: string | undefined; forced: string | null }
const seen: Seen[] = [];
let door = '';

/** The door's context goes into the real runCoreTurn; the fake model reports which tool was forced on the first call. */
async function intoRealCore(ctx: CoreTurnContext): Promise<{ stopReason: 'end_turn'; finalText: string }> {
  let forced: string | null = null;
  const streamSpy = spyOn(llm, 'streamLLMWithTools').mockImplementation(async (_m, _h, opts) => {
    forced = opts?.toolChoice && typeof opts.toolChoice === 'object' ? opts.toolChoice.name : null;
    return 'done';
  });
  try {
    await realRunCoreTurn({ ...ctx, tools: ctx.tools.length ? ctx.tools : TOOLS },
      { stallSeat: null, registeredCellIds: LEDGER, runResearch: async () => ({ ok: true, output: 'x' }) });
  } finally { streamSpy.mockRestore(); }
  seen.push({ door, origin: ctx.turnOrigin, forced });
  console.log(`[route-pin-origin] door=${door} turnOrigin=${ctx.turnOrigin ?? 'unknown'} forced=${forced ?? 'none'}`);
  return { stopReason: 'end_turn', finalText: 'done' };
}

const spies: Array<{ mockRestore(): void }> = [];
let root = '';
let savedSessionRoot: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'route-pin-origin-'));
  savedSessionRoot = process.env.ELANOUS_SESSION_ROOT;
  process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
  spies.push(
    spyOn(memory, 'buildMemoryInjection').mockReturnValue({ block: '', tokens: 0, injectedIds: [] }),
    spyOn(memory, 'buildMemoryInjectionLLM').mockResolvedValue({ block: '', tokens: 0, injectedIds: [] }),
    spyOn(surfaceEvents, 'openSurfaceEventsDb').mockImplementation(() => ({ close() {} } as never)),
    spyOn(surfaceEvents, 'recallEvents').mockReturnValue([]),
    spyOn(userIntent, 'userIntentLogger').mockImplementation(() => ({ emit: () => null } as never)),
    spyOn(surfaceModule, 'resolveSessionSurfaceProfile').mockImplementation(() => ({
      id: 'default', selectionReason: 'test', baselineContexts: [], defaultFamilies: [], conditionalFamilies: [],
    }) as never),
    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(intoRealCore as never),
  );
});
afterEach(() => {
  for (const s of spies.splice(0)) s.mockRestore();
  mock.restore();
  if (savedSessionRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = savedSessionRoot;
  rmSync(root, { recursive: true, force: true });
});
afterAll(() => {
  console.log(`[route-pin-origin] summary ${JSON.stringify(seen)}`);
});

const provider: LLMProvider = {
  name: 'test-provider', defaultModel: 'test-model', available: () => true,
  async *chat() { yield 'plain'; },
  async *streamChat() { yield { type: 'text', delta: 'plain' } as const; },
};
const chatConfig = { chat: {}, llm: { provider: 'test-provider', model: 'test-model', memoryJudge: { enabled: false, crossRecall: false } } } as never;

async function tuiLocalTurn(text: string, from?: { kind: 'human' } | { kind: 'system'; origin: string }): Promise<Seen> {
  const { createSession } = await import('../session/index.js');
  const sessionId = createSession({ provider: 'test-provider', model: 'test-model', source: 'tui' }).id;
  await runTurn({ userConfig: chatConfig, sessionId, userText: text, utteranceSurface: 'tui', systemPrompt: 'seat prompt',
    skipMemoryInjection: true, tools: TOOLS, dispatchTool: async () => ({ ok: true }), provider, coreTurn: true, ...(from ? { from } : {}) });
  return seen.at(-1)!;
}

describe('TUI local turn doors (repl → session/chat runTurn → runCoreTurn)', () => {
  test('entry.ts 3470 / 5314-5315 automatic turn — from {system, scheduled}: machine · 06:57 line forces nothing', async () => {
    door = 'tui:auto-turn(system/scheduled)';
    expect(await tuiLocalTurn(AUTO_TURN, { kind: 'system', origin: 'scheduled' })).toMatchObject({ origin: 'machine', forced: null });
  });
  test('entry.ts 3442 mail notice turn — no from, notice head on the text: forces nothing', async () => {
    door = 'tui:queue-notice(head)';
    const text = withQueueNoticeContext(AUTO_TURN, 'msg-wake', { senders: ['TC'], msgIds: [1] });
    expect(await tuiLocalTurn(text)).toMatchObject({ origin: undefined, forced: null });
  });
  test('entry.ts 6803 person submit — from {human}: «WEB-APP 만들어줘» keeps forcing even with WEB-APP in the ledger', async () => {
    door = 'tui:human';
    expect(await tuiLocalTurn('WEB-APP 만들어줘', { kind: 'human' })).toMatchObject({ origin: 'human', forced: 'app_build' });
  });
  test('no from, no notice head (unknown) — main behaviour: the 06:57 line still forces', async () => {
    door = 'tui:unknown';
    expect(await tuiLocalTurn(AUTO_TURN)).toMatchObject({ origin: undefined, forced: 'app_build' });
  });
});

describe('daemon-session / ACP door (internal turn submit → _meta.input_source → core-turn-bridge)', () => {
  function bridgeTurn(text: string, promptMeta?: Record<string, unknown>) {
    const base = config.getUserConfig();
    spies.push(spyOn(config, 'getUserConfig').mockReturnValue({
      ...base, llm: { ...base.llm, provider: 'openai', model: 'gpt-5.6', fallbackChain: [] },
      chat: { ...base.chat, autoCompact: { ...base.chat.autoCompact, enabled: false } },
      tools: { ...base.tools, deferred: { ...base.tools.deferred, mode: 'off' } },
    }));
    const run = bridgeCoreTurnToAcp({ getMessages: () => [{ role: 'user', content: text }], getTools: () => TOOLS, dispatchTool: async () => ({ ok: true }) });
    return run({ sessionId: 'origin-bridge', cwd: root, userText: text, promptBlocks: [{ type: 'text', text }], ...(promptMeta ? { promptMeta } : {}),
      isAborted: () => false, push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
      pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {}, requestApproval: async () => 'allow-once' as const,
    } as unknown as AcpTurnContext);
  }
  test('internal-turn.ts 348 → daemon-session-submit-runtime.ts 47 → core-turn-bridge: scheduled source = machine · forces nothing', async () => {
    door = 'acp:internal-turn(scheduled)';
    const intent = resolveInternalTurnSubmitIntent({ turnId: 'auto-15', input: AUTO_TURN, origin: 'scheduled' });
    await bridgeTurn(intent.text, writeInputSourceMeta(intent.source));
    expect(seen.at(-1)).toMatchObject({ origin: 'machine', forced: null });
  });
  test('ACP prompt without input_source (unknown) — main behaviour', async () => {
    door = 'acp:unknown';
    await bridgeTurn(AUTO_TURN);
    expect(seen.at(-1)).toMatchObject({ origin: undefined, forced: 'app_build' });
  });
});

describe('daemon prompt door (nexus /prompt → runDaemonPromptTurn)', () => {
  test.each([
    ['scheduled', { kind: 'scheduled', jobId: 'automation-1' }, 'machine', null],
    ['daemon-api (unknown)', { kind: 'daemon-api' }, undefined, 'app_build'],
    ['none (unknown)', null, undefined, 'app_build'],
  ] as const)('source %s', async (label, source, origin, forced) => {
    door = `daemon:${label}`;
    await runDaemonPromptTurn({
      nobodyToAsk: false,
      history: new DaemonSessionHistory(),
      request: { sessionId: `origin-daemon-${label}`, userText: AUTO_TURN, userContent: null, source: source as never, effectiveSystemPrompt: undefined, tools: null },
      toolSurface: { kind: 'chat', specs: TOOLS, dispatch: async () => ({ ok: true }) },
      toolCwd: root, dispatchToolErrorMessage: 'unused',
    });
    expect(seen.at(-1)).toMatchObject({ origin, forced });
  });
});
