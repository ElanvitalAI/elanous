/**
 * TURN-START-BLOCK-REST — src/tui/entry.ts 턴 경계 recorder 배선 계약.
 *
 * showNextTui → runLocalChatTurn 위임 경로에서 한 턴의 시작 경계와 첫 응답 경계
 * (endedBy=stream-open)가 같은 세션 키로 닫혀 `tui.turn-start segments` 로그 한 줄로
 * 남는지를 잰다. 다른 세션 키의 경계는 0건이어야 한다.
 *
 * 세션 스토어(../session/index.js)는 preload 격리 tmp 위에서 실물로 돈다.
 * 테스트가 mock.module 로 바꾸는 process-wide 모듈은 파일 끝 afterAll 에서
 * 원본 namespace 로 되돌린다. 턴 경계 배선 자체(src/tui/entry.ts ·
 * src/tui/turn-start-segments.ts · src/tui/input-lag-probe.ts)는 실물로 돈다 —
 * 닫힌 턴의 줄은 실제 지연 emit(박동 두 번)까지 기다려 읽는다.
 */
// This suite imports the RunShell runtime; bootstrap the shared test key first.
import '../shell-primitive/runshell-test-issuer.js';
import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Terminal } from '@xterm/headless';
import { debug } from '../debug/log.js';
import { writeCliStderr } from '../git-fs/cli-stderr.js';
import {
  TURN_START_CATEGORY,
  TURN_START_SEGMENTS_EVENT,
  setTurnStartSegments,
  type TurnStartSegments,
} from './turn-start-segments.js';
import type { Key } from '../tui.js';
import type { ApprovalOutcome } from '../graph-runner/approval-outcome.js';
import * as tuiOriginal from '../tui.js';
import * as localChatTurnOriginal from '../tui-client/local-chat-turn.js';
import * as spawnElanousOriginal from '../instance/spawn-elanous.js';
import * as localProviderCommandOriginal from '../tui-client/local-provider-command.js';
import * as composerOriginal from './input/composer.js';
import * as backgroundJobStatusOriginal from './chat/background-job-status.js';
import { setActiveAgentWorkerBridge } from '../nexus/worker-registry/agent-worker.js';
import * as executionBadgeOriginal from './chat/execution-badge.js';
import {
  _resetDefaultControlSignalObserverForTesting,
  defaultControlSignalObserver,
} from '../input/control-signal-observer.js';
import {
  _resetDefaultControlSignalBusForTesting,
  defaultControlSignalBus,
  type ControlSignal,
} from '../input/control-signal.js';
import { listPtyManifestRows, removePtyManifest, setPtyManifestDbPathForTesting, updatePtyManifestSession, upsertPtyManifest } from '../pty-shell/pty-manifest.js';
import { getTestStateRoot, setTestStateRoot } from '../nexus/paths.js';
import { setResolveDaemonEndpointForTest } from '../nexus/daemon-endpoint.js';
import { appendSimWorldWatchEvents } from '../ux-sim/world-watch.js';
import * as uxSimWorldOriginal from '../ux-sim/world.js';
import { clearSessionTierOverride } from '../model-tier/session-override.js';
import { resolveLlmTier } from '../model-tier/tier-resolver.js';
import { clearSessionProvider, setSessionProvider } from '../tui-client/session-provider.js';
import { setUserConfigOverlay } from '../user-config/reader.js';
import { NEXT_TUI_ROUTE_REGISTRY, type NextTuiRoute } from './core/registry.js';
import type { NextSidetabHandler } from './sidetab/nl-tool.js';
import type { MessageBlock } from '../conv-substrate/message-block.js';
import { TOOL_DONE_GLYPH, TOOL_RUNNING_GLYPH } from './chat/tool-activity.js';
import { noteExternalEventOne, resetExternalEventOneWire } from './external-event-one-wire.js';
import { globalTaskNotificationQueue } from '../agent/task-notification.js';
import { elanousStateRoot } from '../autopilot/state-paths.js';

// mock.module 복구용 원본 스냅샷 — 정적 import 가 먼저 실행되므로 mock 치환 전 실물이 담긴다.
const restoreTui = { ...tuiOriginal };
const restoreLocalChatTurn = { ...localChatTurnOriginal };
const restoreSpawnElanous = { ...spawnElanousOriginal };
let handPullProbes: string[][] = [];
const restoreLocalProviderCommand = { ...localProviderCommandOriginal };
const restoreComposer = { ...composerOriginal };
const restoreBackgroundJobStatus = { ...backgroundJobStatusOriginal };
const restoreExecutionBadge = { ...executionBadgeOriginal };
const restoreUxSimWorld = { ...uxSimWorldOriginal };

async function expectOriginalModuleExports(actual: object, original: object): Promise<void> {
  const actualExports = actual as Record<string, unknown>;
  for (const [name, value] of Object.entries(original)) {
    expect(actualExports[name]).toBe(value);
  }
}

// readKey 가 내보낼 키 열 — 제출 한 턴 뒤 Ctrl+Q 로 TUI 를 닫는다.
const keys: Key[] = [];
let keysAfterTurn: Key[] = [];
const submittedInputs: string[] = [];
const readKeyTicks: number[] = [];
let pendingReadKeyResolver: ((key: Key) => void) | null = null;
type FakeInterval = { callback: () => void; delayMs: number; active: boolean };
const fakeIntervals: FakeInterval[] = [];
const timerSnapshots: boolean[][] = [];
let beforeFakeTimerTick: (() => void) | null = null;
const loopEvents: Array<{ event: string; data: unknown }> = [];
// 위임한 턴이 실행된 세션 키 — runLocalChatTurn 목격.
const turnsSeen: string[] = [];
const turnTextsSeen: string[] = [];
const turnTiersSeen: Array<{ tier: string; source: string }> = [];
const transcript: string[] = [];
const afterTurnTimers = new Set<ReturnType<typeof setTimeout>>();
const lastPaintChunk = (writes: readonly string[]): string => writes.filter((chunk) => !chunk.startsWith('\x1b]7501;')).at(-1) ?? '';
function replayPaintWrites(writes: readonly string[]): string[] {
  const rows: string[] = [];
  const snapshots: string[] = [];
  for (const write of writes) {
    if (write.includes('\x1b[H\x1b[2J')) rows.length = 0;
    let cursorRow = 0;
    const tokens = write.split(/(\x1b\[[0-9;?]*[A-Za-z])/g);
    for (const token of tokens) {
      const cursor = token.match(/^\x1b\[(\d+);1H$/);
      if (cursor) {
        cursorRow = Math.max(0, Number(cursor[1]) - 1);
      } else if (token === '\x1b[2K') {
        rows[cursorRow] = '';
      } else if (!token.startsWith('\x1b[') && token.length > 0) {
        rows[cursorRow] = `${rows[cursorRow] ?? ''}${token}`;
      }
    }
    snapshots.push(rows.join('\n'));
  }
  return snapshots;
}
// Busy frames are adaptive: expensive renders or a degraded watchdog can exceed a fixed sleep.
// Return the last real frame on timeout so the caller's assertions still report the failure.
async function waitForPaint(predicate: (frame: string) => boolean, timeoutMs = 3000): Promise<string> {
  const deadline = performance.now() + timeoutMs;
  let frame = replayPaintWrites(transcript).at(-1) ?? '';
  while (!predicate(frame) && performance.now() < deadline) {
    await Bun.sleep(10);
    frame = replayPaintWrites(transcript).at(-1) ?? '';
  }
  return frame;
}

const turnAbortSignals: AbortSignal[] = [];
type MockMeasuredUsage = { inputTokens?: number; outputTokens?: number };
let duringTurnHook: ((signal: AbortSignal, emit?: NonNullable<Parameters<typeof localChatTurnOriginal.runLocalChatTurn>[5]>, onUsage?: (usage: MockMeasuredUsage) => void) => void | Promise<void>) | null = null;
let mockChildStatus: string | null = null;
let mockCompactStatus: string | null = null;
type ShellActivityEvent =
  | { phase: 'start'; id: string; name: 'Bash' | 'RunShell'; startedAtMonotonicMs: number }
  | { phase: 'finish'; id: string; name: 'Bash' | 'RunShell' }
  | { phase: 'snapshot'; calls: Array<{ id: string; name: 'Bash' | 'RunShell'; startedAtMonotonicMs: number }> };
let shellActivityHandler: ((event: ShellActivityEvent) => void) | null = null;
let toolActivityHandler: ((event: import('../tui-client/local-chat-turn.js').LocalChatToolActivity) => void) | null = null;
let pushNowResultHandler: ((event: import('../tui-client/local-chat-turn.js').LocalChatPushNowResult) => void) | null = null;
let agentEventHandler: ((event: import('./core/agents.js').AgentDisplayEvent) => void) | null = null;
let backgroundStatusHandler: ((frame: string | null) => void) | null = null;
let delayedPushNowProbe = false;
let pendingPushNowRequestId: string | null = null;
const committedPushNowIds: string[] = [];
const requestedPushNowIds: string[] = [];
let mockToolSnapshot: Array<{ id: string; name: string }> = [];
let mockLocalChatTurnResult: { goalComplete?: boolean; goalStopReason?: string } | undefined;
let mockLocalChatTurnError: string | undefined;
let mockAssistantTextSource = false;
let mockDeltaText = '첫 응답 델타';
let providerCommandCalls: string[] = [];
let recoveryResumeTargetId = '';
let useRealComposerForRecovery = false;
let mockBackgroundLine: string | null = null;
let mockExecutionBadge: string | Error = '🧠 test-model';
let mockLastAnsweredModel: string | null = 'fake-model';
let mockExecutionBadgeReads = 0;
let mockExecutionBadgeObserved: (() => void) | null = null;
let messageBlocksForTurn: MessageBlock[] = [];
let selfHealthListener: ((snapshot: import('../tui/chat/self-health-status.js').NextTuiSelfHealthSnapshot | null) => void) | null = null;
let nextSidetabHandler: NextSidetabHandler | null = null;
let shellApprovalHandler: ((command: string, callId: string) => Promise<boolean | ApprovalOutcome>) | null = null;
let shellApprovalCancelHandler: ((callId: string, reason: 'timeout' | 'turn-cancelled' | 'host-cancelled') => void) | null = null;
const cliStderrEvents: Array<{ data: { source: string; exitCode: number; text: string; rawBase64: string; byteLength: number } }> = [];
let isolatedTestStateRoot: string | undefined;
let priorTestStateRoot: string | undefined;
let priorStateDir: string | undefined;
let priorTrack: string | undefined;
let priorSimWorldId: string | undefined;

function enqueueReadKey(key: Key): void {
  const resolve = pendingReadKeyResolver;
  if (!resolve) { keys.push(key); return; }
  pendingReadKeyResolver = null;
  resolve(key);
}

beforeEach(() => {
  handPullProbes = [];
  providerCommandCalls = [];
  recoveryResumeTargetId = '';
  useRealComposerForRecovery = false;
  mockExecutionBadge = '🧠 test-model';
  mockLastAnsweredModel = 'fake-model';
  mockExecutionBadgeReads = 0;
  priorTestStateRoot = getTestStateRoot();
  priorStateDir = process.env.ELANOUS_STATE_DIR;
  priorTrack = process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRACK;
  priorSimWorldId = process.env.ELANOUS_SIM_WORLD_ID;
  isolatedTestStateRoot = mkdtempSync(join(tmpdir(), 'tui-entry-test-'));
  mkdirSync(join(isolatedTestStateRoot, 'sim'), { recursive: true });
  setTestStateRoot(isolatedTestStateRoot);
  process.env.ELANOUS_STATE_DIR = isolatedTestStateRoot;
  setPtyManifestDbPathForTesting(join(isolatedTestStateRoot, 'pty', 'manifest.db'));
  delete process.env.ELANOUS_SIM_WORLD_ID;
});

mock.module('../tui.js', () => ({
  initTui: () => {},
  initTuiPrimary: () => {},
  closeTui: () => {},
  setTuiAltScreen: () => {},
  setTuiMouseCapture: () => {},
  // In raw mode the real input queue retains injected keys even between reads.
  injectKey: (key: Key) => {
    if (key.name === 'escape' || (key.ctrl && key.name.toLowerCase() === 'q')) return false;
    if (!key.name && !key.raw && keys.includes(key)) return true;
    enqueueReadKey(key);
    return true;
  },
  // Real pendingKeyCount is the unread queue only. A blocked readKey is not an unread key.
  pendingKeyCount: () => keys.length,
  // The real clock stamps a human key; the door's quiet window then blocks the follow-up this file opens.
  lastHumanKeyAt: () => 0,
  readKey: () => {
    const key = keys.shift();
    // 실물 readKey 처럼 키가 오기 전까지는 기다린다(빈 대기열이면 영원히 — 시간초과가 잡는다).
    if (!key) return new Promise<Key>((resolve) => { pendingReadKeyResolver = resolve; });
    if (key.ctrl && key.name === 'q') return Bun.sleep(10).then(() => key);
    const ticks = readKeyTicks.shift() ?? 0;
    for (let i = 0; i < ticks; i += 1) {
      for (const timer of fakeIntervals) if (timer.active) {
        beforeFakeTimerTick?.();
        beforeFakeTimerTick = null;
        timer.callback();
      }
    }
    timerSnapshots.push(fakeIntervals.filter((timer) => timer.delayMs === 17_000).map((timer) => timer.active));
    return Promise.resolve(key);
  },
}));


// The hand-pull capability probe is an external CLI, unrelated to queue delivery. A real
// child outlives Ctrl+Q and writes into the isolated HOME while afterEach removes it.
mock.module('../instance/spawn-elanous.js', () => ({
  ...restoreSpawnElanous,
  spawnElanous: (...call: Parameters<typeof restoreSpawnElanous.spawnElanous>) => {
    const args = call[0];
    if (args.length !== 3 || args[0] !== 'work' || args[1] !== 'next' || args[2] !== '--help') {
      return restoreSpawnElanous.spawnElanous(...call);
    }
    handPullProbes.push([...args]);
    const child = new EventEmitter() as ReturnType<typeof restoreSpawnElanous.spawnElanous>;
    child.unref = () => {};
    queueMicrotask(() => child.emit('exit', 1, null));
    return child;
  },
}));

mock.module('../tui-client/local-chat-turn.js', () => ({
  ...restoreLocalChatTurn,
  setNextSidetabHandler: (handler: NextSidetabHandler | null) => { nextSidetabHandler = handler; },
  setNextSidetabIpcEnabled: () => {},
  setNextTuiPublishApprovalHandler: () => {},
  setNextTuiHarnessAskUserHandler: () => {},
  setNextMemberBoardSessionSource: () => {},
  setNextTuiShellApprovalHandler: (handler: ((command: string, callId: string) => Promise<boolean | ApprovalOutcome>) | null) => { shellApprovalHandler = handler; },
  setNextRunShellCardHandler: () => {},
  setNextTuiShellApprovalCancelHandler: (handler: typeof shellApprovalCancelHandler) => { shellApprovalCancelHandler = handler; },
  runLocalChatTurn: async (
    sessionId: string,
    text: string,
    signal: AbortSignal,
    _cli: unknown,
    _writePrompt: unknown,
    onDelta?: (delta: string, replace?: boolean, source?: 'assistant-text') => void,
    _onCompact?: { onMessageBlock?: (block: MessageBlock) => void; onCompact?: (outcome: { status: string }) => void; onMeasuredUsage?: (usage: MockMeasuredUsage) => void },
    _attachments?: unknown,
    _onStatus?: (text: string) => void,
    _onAgent?: (event: import('./core/agents.js').AgentDisplayEvent) => void,
    onShellActivity?: (event: ShellActivityEvent) => void,
    onToolActivity?: (event: import('../tui-client/local-chat-turn.js').LocalChatToolActivity) => void,
    onPushNowResult?: (event: import('../tui-client/local-chat-turn.js').LocalChatPushNowResult) => void,
  ) => {
    turnAbortSignals.push(signal);
    shellActivityHandler = onShellActivity ?? null;
    toolActivityHandler = onToolActivity ?? null;
    pushNowResultHandler = onPushNowResult ?? null;
    agentEventHandler = _onAgent ?? null;
    turnsSeen.push(sessionId);
    turnTextsSeen.push(text);
    const tier = resolveLlmTier(undefined, 'openai-codex', { sessionId });
    turnTiersSeen.push({ tier: tier.tier, source: tier.source });
    onDelta?.(mockDeltaText, undefined, mockAssistantTextSource ? 'assistant-text' : undefined);
    if (mockChildStatus) _onStatus?.(mockChildStatus);
    if (mockCompactStatus) _onCompact?.onCompact?.({ status: mockCompactStatus });
    for (const block of messageBlocksForTurn) _onCompact?.onMessageBlock?.(block);
    messageBlocksForTurn = [];
    await duringTurnHook?.(signal, onDelta, _onCompact?.onMeasuredUsage);
    const afterTurn = keysAfterTurn;
    keysAfterTurn = [];
    if (afterTurn.length) {
      const timer = setTimeout(() => {
        afterTurnTimers.delete(timer);
        afterTurn.forEach(enqueueReadKey);
      }, 25);
      afterTurnTimers.add(timer);
    }
    if (mockLocalChatTurnError) {
      appendMessage(sessionId, { role: 'user', content: text, ts: new Date().toISOString() });
      throw new Error(mockLocalChatTurnError);
    }
    return mockLocalChatTurnResult;
  },
  requestLocalChatShellActivitySnapshot: () => {
    shellActivityHandler?.({ phase: 'snapshot', calls: [] });
    queueMicrotask(() => toolActivityHandler?.({ phase: 'snapshot', calls: [...mockToolSnapshot] }));
    return true;
  },
  requestLocalChatPushNow: (_sessionId: string, requestId: string) => {
    requestedPushNowIds.push(requestId);
    if (delayedPushNowProbe) pendingPushNowRequestId = requestId;
    else queueMicrotask(() => pushNowResultHandler?.({ requestId, outcome: mockToolSnapshot.length ? 'deferred' : 'ready', activeTools: mockToolSnapshot.map((call) => call.name) }));
    return true;
  },
  commitLocalChatPushNow: (_sessionId: string, requestId: string) => {
    committedPushNowIds.push(requestId);
    queueMicrotask(() => pushNowResultHandler?.({ requestId, outcome: mockToolSnapshot.length ? 'deferred' : 'interrupted', activeTools: mockToolSnapshot.map((call) => call.name) }));
    return true;
  },
  closeLocalChatSession: async () => {},
  // 실물은 구독 정지 함수를 반환한다 — entry 가 backgroundSubscription.stop ??= 로 싣는 값이다.
  onLocalChatBackgroundStatus: (_sessionId: string, onFrame: (frame: string | null) => void) => {
    backgroundStatusHandler = onFrame;
    return () => { backgroundStatusHandler = null; };
  },
  onLocalChatSelfHealthStatus: (
    _sessionId: string,
    listener: (snapshot: import('../tui/chat/self-health-status.js').NextTuiSelfHealthSnapshot | null) => void,
  ) => {
    selfHealthListener = listener;
    return () => { selfHealthListener = null; };
  },
  localChatModel: () => mockLastAnsweredModel,
}));

mock.module('../tui-client/local-provider-command.js', () => ({
  runLocalProviderCommand: async (command: string, _signal: AbortSignal, onLine: (line: string) => void) => {
    providerCommandCalls.push(command);
    onLine('provider recovery command completed');
    if (!recoveryResumeTargetId) return;
    setTimeout(() => {
      submittedInputs.push(`/resume ${recoveryResumeTargetId}`);
      enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    }, 25);
    setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' }), 200);
  },
}));

mock.module('./input/composer.js', () => ({
  MOUSE_RESIDUE_WINDOW_MS: 500,
  MouseResidueGuard: class {
    arm(): void {}
    accept(): { kind: 'pass' } {
      return { kind: 'pass' };
    }
  },
  emptyComposer: () => ({ text: '' }),
  applyComposerKey: (state: unknown, key: Key) => {
    if (useRealComposerForRecovery) {
      return restoreComposer.applyComposerKey(state as Parameters<typeof restoreComposer.applyComposerKey>[0], key);
    }
    if (key.ctrl && key.name === 'q') return { state, action: 'quit' };
    if (key.name === 'enter') {
      const currentText = typeof state === 'object' && state !== null && 'text' in state
        ? String((state as { text?: unknown }).text ?? '')
        : '';
      const submitted = submittedInputs.shift() ?? currentText;
      if (submitted) return { state, action: 'submit', submitted };
    }
    return { state, action: 'edit' };
  },
  composerViewport: () => ({ lines: [duringTurnHook ? '❯ ' : ''], line: duringTurnHook ? '❯ ' : '',
    cursorRow: 0, cursorCol: 1, pageSize: 1, scroll: 0 }),
  wheelDirection: () => null,
}));

mock.module('./chat/background-job-status.js', () => ({
  BackgroundJobStatus: class {
    snapshot(): null { return null; }
    // Production BackgroundJobStatus.line() returns '' when idle (never null); notice-gate backgroundRow splits it.
    line(): string {
      return mockBackgroundLine ?? '';
    }
    setSessionId(): void {}
    clear(): void {}
  },
}));

mock.module('./chat/execution-badge.js', () => ({ resolveDashboardExecutionBadge: () => {
  mockExecutionBadgeReads++;
  mockExecutionBadgeObserved?.();
  if (mockExecutionBadge instanceof Error) throw mockExecutionBadge;
  return mockExecutionBadge;
} }));

const { draftToRestoreAfterQueuedSubmission, nextTuiShellEscDecision, shellApprovalCommandViewport, showNextTui } = await import('./entry.js');
const { LONG_SHELL_ESC_CONFIRMATION_MS } = await import('../esc-abort-gate.js');
const { appendMessage, createSession, getActiveSessionId, loadSession, setActiveSessionId } = await import('../session/index.js');

// 턴 경계 줄을 debug.log 진입에서 캡처한다 — 싱크 등록 여부와 무관하게 recorder 가 남긴 줄이 여기를 지난다.
const rawDebugLog = debug.log;
const captured: Array<{ data: TurnStartSegments }> = [];
const captureDebugLog = ((category: string, event: string, data?: unknown) => {
  if (category === TURN_START_CATEGORY && event === TURN_START_SEGMENTS_EVENT) {
    captured.push({ data: data as TurnStartSegments });
  }
  if (category === 'dashboard.loop') loopEvents.push({ event, data });
  return rawDebugLog.call(debug, category, event, data);
}) as typeof debug.log;
debug.log = captureDebugLog;

afterEach(() => {
  debug.log = rawDebugLog;
  setTurnStartSegments(null);
  for (const timer of afterTurnTimers) clearTimeout(timer);
  afterTurnTimers.clear();
  keys.length = 0;
  keysAfterTurn = [];
  pendingReadKeyResolver = null;
  submittedInputs.length = 0;
  readKeyTicks.length = 0;
  fakeIntervals.length = 0;
  beforeFakeTimerTick = null;
  timerSnapshots.length = 0;
  loopEvents.length = 0;
  for (const sessionId of turnsSeen) clearSessionTierOverride(sessionId);
  turnsSeen.length = 0;
  turnTextsSeen.length = 0;
  turnTiersSeen.length = 0;
  transcript.length = 0;
  turnAbortSignals.length = 0;
  shellActivityHandler = null;
  toolActivityHandler = null;
  mockToolSnapshot = [];
  pushNowResultHandler = null;
  agentEventHandler = null;
  backgroundStatusHandler = null;
  delayedPushNowProbe = false;
  pendingPushNowRequestId = null;
  committedPushNowIds.length = 0;
  requestedPushNowIds.length = 0;
  duringTurnHook = null;
  mockChildStatus = null;
  mockCompactStatus = null;
  mockLocalChatTurnResult = undefined;
  mockLocalChatTurnError = undefined;
  mockAssistantTextSource = false;
  mockExecutionBadgeObserved = null;
  mockDeltaText = '첫 응답 델타';
  mockBackgroundLine = null;
  messageBlocksForTurn = [];
  selfHealthListener = null;
  nextSidetabHandler = null;
  shellApprovalHandler = null;
  shellApprovalCancelHandler = null;
  mockBackgroundLine = null;
  selfHealthListener = null;
  cliStderrEvents.length = 0;
  Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: undefined, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: undefined, configurable: true });
  const testRoot = isolatedTestStateRoot;
  setPtyManifestDbPathForTesting(null);
  if (priorTrack === undefined) delete process.env.ELANOUS_TRACK;
  else process.env.ELANOUS_TRACK = priorTrack;
  if (priorStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
  else process.env.ELANOUS_STATE_DIR = priorStateDir;
  if (priorSimWorldId === undefined) delete process.env.ELANOUS_SIM_WORLD_ID;
  else process.env.ELANOUS_SIM_WORLD_ID = priorSimWorldId;
  setTestStateRoot(priorTestStateRoot ?? null);
  // showNextTui wires a process-global worker-registry bridge (#42099) on this test's state root; drop it (closing its
  // sqlite) before the root is deleted, or the next test renders through a handle to a deleted file (SQLITE_IOERR_VNODE).
  setActiveAgentWorkerBridge(null);
  if (testRoot) rmSync(testRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  expect(process.env.ELANOUS_TRACK).toBe(priorTrack);
  expect(process.env.ELANOUS_STATE_DIR).toBe(priorStateDir);
  expect(process.env.ELANOUS_SIM_WORLD_ID).toBe(priorSimWorldId);
  expect(getTestStateRoot()).toBe(priorTestStateRoot);
  expect(testRoot === undefined || existsSync(testRoot)).toBe(false);
  isolatedTestStateRoot = undefined;
  mock.module('../ux-sim/world.js', () => restoreUxSimWorld);
});

test('Next TUI confirms only shell calls at the long-execution threshold', () => {
  const wallClock = spyOn(Date, 'now').mockReturnValue(Number.MIN_SAFE_INTEGER);
  const startedAtMonotonicMs = performance.now();
  const active = new Map([['call', { name: 'RunShell' as const, startedAtMonotonicMs }]]);
  try {
    expect(nextTuiShellEscDecision(active, startedAtMonotonicMs + LONG_SHELL_ESC_CONFIRMATION_MS - (LONG_SHELL_ESC_CONFIRMATION_MS / LONG_SHELL_ESC_CONFIRMATION_MS))).toBe('abort');
    expect(nextTuiShellEscDecision(active, startedAtMonotonicMs + LONG_SHELL_ESC_CONFIRMATION_MS)).toBe('confirm');
    // Source: delayed cross-process events retain monotonic execution time despite the wall-clock jump simulated above.
    expect(nextTuiShellEscDecision(active, startedAtMonotonicMs + LONG_SHELL_ESC_CONFIRMATION_MS + 1_000)).toBe('confirm');
    expect(nextTuiShellEscDecision(new Map(), startedAtMonotonicMs)).toBeNull();
  } finally { wallClock.mockRestore(); }
});

test('Bash approval viewport uses the reduced composer width when a sidetab is open', () => {
  const command = `rm -rf /tmp/demo && printf '${'x'.repeat(2_000)}' && echo NT_SW1_END`;
  const viewport = shellApprovalCommandViewport(command, 100, 35, 30, Number.MAX_SAFE_INTEGER);
  expect(viewport.lines.slice(viewport.scroll, viewport.scroll + viewport.pageSize).join('').replace(/\s/g, '')).toContain('NT_SW1_END');
});

test('compact screen keeps welcome state, model and background graph status visible', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true }); // Source: standard PTY width used by adjacent showNextTui viewport tests.
  Object.defineProperty(process.stdout, 'rows', { value: 6, configurable: true }); // Source: compact-height integration case for the TUI first screen.
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  mockBackgroundLine = '[graph] triage ok · failed start';
  setSessionProvider(session.id, { provider: 'openai-codex', model: 'compact-model' });
  keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'collapsed', compactHeight: 6 });
    const screen = transcript.join('');
    expect(screen).toContain("Enter send");
    // A six-row screen keeps attention and work counters before the model.
    expect(screen).toContain('Queue 0');
    expect(screen).not.toContain('compact-model');
    expect(screen).toContain(mockBackgroundLine);
    expect(screen).not.toContain('NaN;');
  } finally {
    clearSessionProvider(session.id);
    process.stdout.write = output;
  }
});

test('open sidetab first paint preserves the primary viewport before clearing', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 8, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'open', compactHeight: 8 });
    const flush = `\x1b[?25l\x1b[8;1H${'\r\n'.repeat(8)}`;
    const clear = '\x1b[H\x1b[2J';
    expect(transcript.join('')).toContain(flush);
    expect(transcript.join('')).toContain(clear);
    expect(transcript.findIndex((chunk) => chunk.includes(flush)) < transcript.findIndex((chunk) => chunk.includes(clear))).toBe(true);
  } finally {
    process.stdout.write = output;
  }
});

test('first-paint boundary matrix: compact sidetab reopen repaints rows overwritten by chat', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 40, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 8, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  keys.push(
    { name: '\\', ctrl: true, shift: false, raw: '\x1c' },
    { name: 'x', ctrl: false, shift: false, raw: 'x' },
    { name: '\\', ctrl: true, shift: false, raw: '\x1c' },
    { name: 'x', ctrl: false, shift: false, raw: 'x' },
    { name: 'q', ctrl: true, shift: false, raw: '\x11' },
  );
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'open', compactHeight: 8 });
    const terminal = new Terminal({ cols: 40, rows: 8, scrollback: 200, allowProposedApi: true });
    try {
      await new Promise<void>((done) => terminal.write(transcript.join(''), done));
      const screen = Array.from({ length: terminal.rows }, (_, row) =>
        terminal.buffer.active.getLine(terminal.buffer.active.viewportY + row)?.translateToString(true) ?? '');
      expect(screen.join('\n')).toContain('Sessions · 0');
    } finally { terminal.dispose(); }
  } finally {
    process.stdout.write = output;
  }
});

test('selected model refreshes after the model changes during a turn', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true }); // Source: standard integration viewport used by adjacent showNextTui tests.
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true }); // Source: standard integration viewport used by adjacent showNextTui tests.
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const previousOverlay = setUserConfigOverlay((config) => ({ ...config, modelTier: undefined }));
  setSessionProvider(session.id, { provider: 'openai-codex', model: 'first-model' });
  duringTurnHook = () => {
    mockExecutionBadge = '🧠 stale-route-model';
    setSessionProvider(session.id, { provider: 'openai-codex', model: 'updated-model' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('start a turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(transcript.join('')).toContain('first-model');
    expect(transcript.join('')).toContain('updated-model');
    expect(transcript.join('')).not.toContain('stale-route-model');
  } finally {
    clearSessionProvider(session.id);
    setUserConfigOverlay(previousOverlay);
    process.stdout.write = output;
  }
});

test('execution model badge refreshes after the model changes during a turn (gpt-6.1-terra -> gpt-6.1-sol)', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true }); // Source: standard integration viewport used by adjacent showNextTui tests.
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true }); // Source: standard integration viewport used by adjacent showNextTui tests.
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const previousOverlay = setUserConfigOverlay((config) => ({ ...config, modelTier: undefined }));
  setSessionProvider(session.id, { provider: 'openai-codex', model: 'gpt-6.1-terra' });
  duringTurnHook = () => { setSessionProvider(session.id, { provider: 'openai-codex', model: 'gpt-6.1-sol' }); };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('start a turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(transcript.join('')).toContain('gpt-6.1-terra');
    expect(transcript.join('')).toContain('gpt-6.1-sol');
  } finally {
    clearSessionProvider(session.id);
    setUserConfigOverlay(previousOverlay);
    process.stdout.write = output;
  }
}, 15_000);

test('health header observation ignores a foreign session and unsubscribes on exit', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  let accepted = false;
  const staleListenerHolder: { current: typeof selfHealthListener } = { current: null };
  let ownSnapshot: import('./chat/self-health-status.js').NextTuiSelfHealthSnapshot | null = null;
  duringTurnHook = () => {
    const listener = selfHealthListener;
    expect(listener).not.toBeNull();
    const snapshot = {
      sessionId: session.id, capturedAt: Date.now(), line: 'fake health', source: 'checkout' as const,
      runningSha: null, installedSha: null, errorCount: 0, representativeError: null,
      creditSource: null, creditKnown: false,
    };
    staleListenerHolder.current = listener;
    ownSnapshot = snapshot;
    const beforeForeign = transcript.length;
    listener!({ ...snapshot, sessionId: 'foreign-session' });
    expect(transcript.length).toBe(beforeForeign);
    listener!(snapshot);
    accepted = transcript.length > beforeForeign;
    const beforeStale = transcript.length;
    listener!({ ...snapshot, capturedAt: snapshot.capturedAt - 1, errorCount: 2 });
    expect(transcript.length).toBe(beforeStale);
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('health observation');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(accepted).toBe(true);
    expect(selfHealthListener).toBeNull();
    const afterExit = transcript.length;
    staleListenerHolder.current?.(ownSnapshot);
    expect(transcript.length).toBe(afterExit);
  } finally { process.stdout.write = output; }
});

test('model badge resolver failure does not loop renders and retries after an external input event', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const previousOverlay = setUserConfigOverlay((config) => ({ ...config, modelTier: undefined, llm: { ...config.llm, provider: 'auto', model: 'auto' } }));
  // With no selected route or last answer, the recovered execution badge is visible.
  mockLastAnsweredModel = null;
  mockExecutionBadge = new Error('temporary config read failure');
  let readsBeforeRetry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let quitTimer: ReturnType<typeof setTimeout> | undefined;
  mockExecutionBadgeObserved = () => {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      readsBeforeRetry = mockExecutionBadgeReads;
      mockExecutionBadge = '🧠 recovered-model';
      enqueueReadKey({ name: 'down', ctrl: false, shift: false, raw: '\x1b[B' });
      quitTimer = setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' }), 30);
    }, 30);
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(readsBeforeRetry).toBeGreaterThan(0);
    expect(readsBeforeRetry).toBeLessThanOrEqual(2);
    expect(mockExecutionBadgeReads).toBeGreaterThan(readsBeforeRetry);
    expect(replayPaintWrites(transcript).some((frame) => frame.includes('recovered-model'))).toBe(true);
  } finally {
    if (retryTimer) clearTimeout(retryTimer);
    if (quitTimer) clearTimeout(quitTimer);
    mockExecutionBadgeObserved = null;
    setUserConfigOverlay(previousOverlay);
    process.stdout.write = output;
  }
}, 15_000);

test('selected route remains visible after the model badge resolver recovers', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true }); // not-policy: standard terminal width for this screen fixture.
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true }); // not-policy: standard terminal height for this screen fixture.
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const previousOverlay = setUserConfigOverlay((config) => ({ ...config, modelTier: undefined }));
  setSessionProvider(session.id, { provider: 'openai-codex', model: 'selected-model' });
  mockExecutionBadge = new Error('temporary config read failure');
  let readsBeforeRetry = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let quitTimer: ReturnType<typeof setTimeout> | undefined;
  mockExecutionBadgeObserved = () => {
    if (retryTimer) return;
    retryTimer = setTimeout(() => {
      readsBeforeRetry = mockExecutionBadgeReads;
      mockExecutionBadge = '🧠 recovered-model';
      enqueueReadKey({ name: 'down', ctrl: false, shift: false, raw: '\x1b[B' });
      quitTimer = setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' }), 30); // not-policy: allow the retry render to complete before quitting.
    }, 30); // not-policy: allow asynchronous resolver failure to settle.
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(readsBeforeRetry).toBeGreaterThan(0);
    expect(readsBeforeRetry).toBeLessThanOrEqual(2);
    expect(mockExecutionBadgeReads).toBeGreaterThan(readsBeforeRetry);
    expect(replayPaintWrites(transcript).some((frame) => frame.includes('selected-model'))).toBe(true);
    expect(transcript.join('')).not.toContain('recovered-model');
  } finally {
    if (retryTimer) clearTimeout(retryTimer);
    if (quitTimer) clearTimeout(quitTimer);
    mockExecutionBadgeObserved = null;
    clearSessionProvider(session.id);
    setUserConfigOverlay(previousOverlay);
    process.stdout.write = output;
  }
}, 15_000);

test('narrow live status stays visible while the attachment page hint is active', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 28, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 12, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  submittedInputs.push('/context', 'start a turn');
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  duringTurnHook = () => Bun.sleep(40);
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({
      resumeSessionId: session.id,
      sidetabMode: 'off',
      compactHeight: 8,
      contextAttachmentsForTest: Array.from({ length: 5 }, (_, index) => [
        `[attached ${index + 1}: document-${index + 1}.md]`,
        `/attachments/${String.fromCharCode(97 + index).repeat(180)}.md`,
      ] as const),
    });
    expect(replayPaintWrites(transcript).some((frame) => frame.includes('PgUp/PgDn') && frame.includes('Working on start a turn'))).toBe(true);
  } finally {
    process.stdout.write = output;
  }
});

test('unrelated provider error containing Codex auth words stays generic on screen and resume', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  mockLocalChatTurnError = 'unrelated provider: Codex 인증이 준비되지 않았습니다. 주인 호스트에서 접근 미러를 갱신하세요.';
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('test failed turn');
  const output = process.stdout.write;
  let quitQueued = false;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = String(chunk);
    transcript.push(text);
    if (!quitQueued && text.includes('Could not process the request.')) {
      quitQueued = true;
      enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    }
    return true;
  }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const screen = transcript.join('');
    expect(screen).toContain('Could not process the request.');
    expect(screen).not.toContain('Codex 인증이 준비되지 않았습니다');
    expect(screen).toContain('↑ recall input → Enter resend');
    expect(loadSession(session.id)?.messages.some((message) => message.replyFailure === true)).toBe(true);
    transcript.length = 0;
    mockLocalChatTurnError = undefined;
    keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const resumed = transcript.join('');
    expect(resumed).toContain('Could not process the request.');
    expect(resumed).not.toContain('Codex 인증이 준비되지 않았습니다');
  } finally {
    process.stdout.write = output;
  }
});

test('partial raw reply and stream disconnect do not expose the delta or error through Next TUI', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  mockLocalChatTurnError = 'stream disconnected after partial reply';
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('test interrupted stream');
  const output = process.stdout.write;
  let quitQueued = false;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = String(chunk);
    transcript.push(text);
    if (!quitQueued && text.includes('Could not process the request.')) {
      quitQueued = true;
      enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    }
    return true;
  }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const screen = transcript.join('');
    expect(turnTextsSeen).toContain('test interrupted stream');
    expect(screen).toContain('Working on test interrupted stream');
    expect(screen).toContain('Could not process the request.');
    expect(screen).not.toContain('첫 응답 델타');
    expect(screen).not.toContain('stream disconnected after partial reply');
  } finally {
    process.stdout.write = output;
  }
});

test.each(['basic', 'log'] as const)('%s focus paints classified assistant text or explicitly opened diagnostics before settlement', async (mode) => {
  mockAssistantTextSource = mode === 'basic';
  mockDeltaText = '첫 응답 델타\nDEMO_API_KEY=private-fixture-value-123456\n\x1b]52;c;PRIVATE-CLIPBOARD\x07';
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('이 폴더에서 콘서트 티케팅 시스템을 만들어줘. 프론트엔드, 백엔드 시스템을 설계하고 실제 배포해줘');
  const priorLog = debug.log;
  debug.log = ((category: string, event: string, data?: unknown) => {
    if (category === 'turn-life' && event === 'turn-life:idle') {
      setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' }), 0);
    }
    return priorLog.call(debug, category, event, data);
  }) as typeof debug.log;
  let streamingFrames: string[] = [];
  duringTurnHook = async () => {
    if (mode === 'log') {
      enqueueReadKey({ name: 'pageup', ctrl: false, shift: false, raw: '\x1b[5~' });
      await Bun.sleep(10);
      enqueueReadKey({ name: 'pagedown', ctrl: false, shift: false, raw: '\x1b[6~' });
    }
    await Bun.sleep(10);
    streamingFrames = replayPaintWrites(transcript);
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const progress = mode === 'basic' ? 'Working on' : 'Responding';
    expect(streamingFrames.some((frame) => frame.includes('첫 응답 델타') && frame.includes(progress))).toBe(true);
    expect(streamingFrames.some((frame) => frame.includes('첫 응답 델타') && frame.includes(mode === 'basic' ? 'Working on ' : 'Responding'))).toBe(true);
    expect(transcript.join('')).not.toContain('private-fixture-value-123456');
    expect(transcript.join('')).not.toContain('PRIVATE-CLIPBOARD');
    expect(replayPaintWrites(transcript).at(-1)).not.toContain('첫 응답 델타');
    expect(loadSession(session.id)?.messages.some((message) => message.content.includes('첫 응답 델타'))).toBe(false);
  } finally {
    debug.log = priorLog;
    process.stdout.write = output;
  }
});

test('live assistant output estimates grow on deltas, ignore replace/diagnostics and reset on the next turn', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  mockAssistantTextSource = true;
  mockDeltaText = 'abcd ';
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const ask = '이 폴더에서 콘서트 티케팅 시스템을 만들어줘. 프론트엔드, 백엔드 시스템을 설계하고 실제 배포해줘';
  submittedInputs.push(ask, ask);
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  const observed: string[] = [];
  let turns = 0;
  duringTurnHook = async (_signal, emit) => {
    observed.push(replayPaintWrites(transcript).at(-1) ?? '');
    if (++turns === 1) {
      emit?.('efgh ', false, 'assistant-text');
      await Bun.sleep(40); // 출처: #37786 — 33ms preview paint throttle 다음 프레임을 관측한다.
      observed.push(replayPaintWrites(transcript).at(-1) ?? '');
      emit?.('canonical replacement', true, 'assistant-text');
      emit?.('PRIVATE diagnostic', false);
      await Bun.sleep(40);
      observed.push(replayPaintWrites(transcript).at(-1) ?? '');
      keysAfterTurn = [{ name: 'enter', ctrl: false, shift: false, raw: '\r' }];
    } else keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(turns).toBe(2);
    expect(observed[0]).toContain('↓~2');
    expect(observed[1]).toContain('↓~3');
    expect(observed[2]).toContain('↓~3');
    expect(observed[2]).not.toContain('PRIVATE diagnostic');
    expect(observed[3]).toContain('↓~2');
  } finally {
    process.stdout.write = output;
  }
});

test('paint wait returns the actual frame when no matching paint arrives', async () => {
  transcript.push('still pending');
  const frame = await waitForPaint(value => value.includes('never painted'), 0);
  expect(frame).toBe('still pending');
  expect(frame).not.toContain('never painted');
});

test('streaming partial measured usage keeps the input count and growing output estimate', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  mockAssistantTextSource = true;
  mockDeltaText = 'abcd ';
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  submittedInputs.push('stream partial usage');
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  const observed: string[] = [];
  duringTurnHook = async (_signal, emit, onUsage) => {
    onUsage?.({ inputTokens: 77 });
    observed.push(await waitForPaint(frame => frame.includes('↑77 ↓~2')));
    emit?.('efgh ', false, 'assistant-text');
    observed.push(await waitForPaint(frame => frame.includes('↑77 ↓~3')));
    onUsage?.({ inputTokens: 77, outputTokens: 0 });
    observed.push(await waitForPaint(frame => frame.includes('↑77 ↓0')));
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(observed[0]).toContain('↑77 ↓~2');
    expect(observed[0]).toContain('Working on stream partial usage');
    expect(observed[1]).toContain('↑77 ↓~3');
    expect(observed[2]).toContain('↑77 ↓0');
    expect(observed[2]).not.toContain('↓~');
  } finally {
    process.stdout.write = output;
  }
});

test('Next TUI status frames cannot expose child diagnostics on the basic screen', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  mockChildStatus = 'tool failed: token=secret-output';
  mockCompactStatus = 'compacted: token=secret-compact';
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('test status boundary');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const screen = transcript.join('');
    expect(screen).not.toContain('secret-output');
    expect(screen).not.toContain('secret-compact');
    expect(screen).not.toContain('tool failed');
  } finally {
    process.stdout.write = output;
  }
});

test('compact Next TUI projects shell and tool activity without internal names', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  // 출처: 위 status-frame 회귀와 같은 80×18 compact 화면 fixture.
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: 'test activity boundary', ts: new Date().toISOString() });
  duringTurnHook = () => {
    shellActivityHandler?.({ phase: 'start', id: 'shell', name: 'Bash', startedAtMonotonicMs: performance.now() });
    shellActivityHandler?.({ phase: 'finish', id: 'shell', name: 'Bash' });
    toolActivityHandler?.({ phase: 'start', id: 'private', name: 'PRIVATE-tool-diagnostic' });
    agentEventHandler?.({ phase: 'start', id: 'child-private', description: 'PRIVATE-agent-command' });
    toolActivityHandler?.({ phase: 'finish', id: 'private', name: 'PRIVATE-tool-diagnostic' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('test activity boundary');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off', compactHeight: 18 });
    const screen = transcript.join('');
    expect(screen).toContain('Working on test activity boundary');
    expect(screen).not.toContain('Bash 실행 중');
    expect(screen).not.toContain('PRIVATE-tool-diagnostic');
    expect(screen).not.toContain('PRIVATE-agent-command');
    expect(screen).not.toContain('실행 중인 도구');
    expect(screen).toContain('Details folded · ctrl+o for details');
    expect(screen).toContain('✓ Details folded · ctrl+o for details');
  } finally {
    process.stdout.write = output;
  }
});

test('resumed Next TUI basic chat hides saved tool output and interim prose', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: '질문', ts: '2026-11-12T00:00:00Z' });
  appendMessage(session.id, { role: 'assistant', content: '내부 초안 PRIVATE', goalInterim: true, ts: '2026-11-12T00:00:01Z' });
  appendMessage(session.id, { role: 'tool', content: 'stdout SECRET', toolName: 'Bash SECRET', toolResult: 'stdout SECRET', ts: '2026-11-12T00:00:02Z' });
  appendMessage(session.id, { role: 'assistant', content: '    안전한 최종 답\n\t탭 들여쓰기\n\n```ts\nfunction answer() {\n    return 42;\n}\n```', replyFinal: true, ts: '2026-11-12T00:00:03Z' });
  keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const screen = transcript.join('');
    expect(screen).toContain('안전한 최종 답');
    expect(screen).toContain('    안전한 최종 답');
    // Replies carry no speaker label or continuation prefix any more, so a tab-indented row sits 2 columns left.
    expect(screen).toContain('    탭 들여쓰기');
    expect(screen).toContain('    return 42;');
    expect(screen).not.toContain('stdout SECRET');
    expect(screen).not.toContain('Bash SECRET');
    expect(screen).not.toContain('내부 초안 PRIVATE');
  } finally {
    process.stdout.write = output;
  }
});

test('resumed Next TUI restores the last legacy answer without a replyFinal field', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: '첫 질문', ts: '2026-11-12T00:00:00Z' });
  appendMessage(session.id, { role: 'assistant', content: 'LEGACY_FINAL_ANSWER', ts: '2026-11-12T00:00:01Z' });
  keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(transcript.join('')).toContain('LEGACY_FINAL_ANSWER');
    expect(transcript.join('')).toContain('완료 여부 확인 안 됨');
  } finally { process.stdout.write = output; }
});

test('resumed Next display keeps an action-shaped list inside an unclosed tilde fence', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: '코드', ts: '2026-11-12T00:00:00Z' });
  appendMessage(session.id, { role: 'assistant',
    content: '설명\n\n~~~text\n코드\n\n할 일:\n- 비밀 목록',
    replyFinal: true, ts: '2026-11-12T00:00:01Z' });
  keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const screen = transcript.join('');
    expect(screen).toContain('할 일:');
    expect(screen).toContain('- 비밀 목록');
    expect(screen).not.toContain('할 일: 비밀 목록');
  } finally { process.stdout.write = output; }
});

test('does not restore an identical queued subscription draft', () => {
  const subscriptionPrompt = '새롭게 구독을 시작하였으니 일단 풍부하게 쓰고 있어주세요';

  expect(draftToRestoreAfterQueuedSubmission(subscriptionPrompt, subscriptionPrompt)).toBeNull();
  expect(draftToRestoreAfterQueuedSubmission(` ${subscriptionPrompt} `, subscriptionPrompt)).toBeNull();
  expect(draftToRestoreAfterQueuedSubmission('다음으로 확인할 내용', subscriptionPrompt)).toBe('다음으로 확인할 내용');
});

test('failed turn retry restores the prompt through the real composer in showNextTui', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  mockLocalChatTurnError = 'provider unavailable';
  duringTurnHook = () => {
    if (turnsSeen.length === 1) {
      useRealComposerForRecovery = true;
      keysAfterTurn = [
        { name: 'up', ctrl: false, shift: false, raw: '\x1b[A' },
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      ];
      return;
    }
    mockLocalChatTurnError = undefined;
    useRealComposerForRecovery = false;
    keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('test failed turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(turnTextsSeen).toEqual(['test failed turn', 'test failed turn']);
  } finally {
    process.stdout.write = output;
  }
}, 10_000);

test('failed-turn recovery guidance dispatches retry, provider lookup and resume through the real input loop', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const resumeTarget = createSession({ source: 'tui' });
  recoveryResumeTargetId = resumeTarget.id.slice(0, 8);
  useRealComposerForRecovery = false;
  appendMessage(resumeTarget.id, { role: 'assistant', content: 'resume target', ts: new Date().toISOString() });
  mockLocalChatTurnError = 'provider unavailable';
  duringTurnHook = () => {
    if (turnsSeen.length === 1) {
      // The recovery card's ↑ path recalls the failed prompt, then Enter retries it.
      submittedInputs.push('test failed turn');
      keysAfterTurn = [
        { name: 'up', ctrl: false, shift: false, raw: '\x1b[A' },
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      ];
      return;
    }
    mockLocalChatTurnError = undefined;
    submittedInputs.push('/provider models openai-codex');
    keysAfterTurn = [
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
    ];
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('test failed turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(turnsSeen).toHaveLength(2);
    expect(turnTextsSeen).toEqual(['test failed turn', 'test failed turn']);
    expect(providerCommandCalls).toEqual(['models openai-codex']);
    expect(getActiveSessionId()).toBe(resumeTarget.id);
    expect(transcript.join('')).toContain('provider recovery command completed');
  } finally {
    process.stdout.write = output;
  }
}, 10_000);

test('risky Bash approval is an inline prompt and only a human y dispatch decision is accepted', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const riskyCommand = `rm -rf /tmp/demo && printf '${'x'.repeat(2_000)}' && echo NT_SW1_END`;
  const decisions: Array<boolean | ApprovalOutcome> = [];
  duringTurnHook = async () => {
    const pending = shellApprovalHandler?.(riskyCommand, 'pty-approval-1') ?? Promise.resolve(false);
    await Promise.resolve();
    for (let index = 0; index < 30; index++) enqueueReadKey({ name: 'down', ctrl: false, shift: false, raw: '\x1b[B' });
    enqueueReadKey({ name: 'y', ctrl: false, shift: false, raw: 'y' });
    decisions.push(await pending);
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('run the requested command');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const frame = transcript.join('');
    expect(frame).toContain("Bash approval");
    expect(frame).toContain('rm -rf /tmp/demo');
    expect(frame).toContain('NT_SW1_END');
    expect(frame).toContain("Enter default N");
    expect(decisions).toEqual([{ approved: true }]);
  } finally {
    process.stdout.write = output;
  }
}, 20_000);

test('Bash approval timeout closes the prompt and resolves as denied', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const decisions: Array<boolean | ApprovalOutcome> = [];
  duringTurnHook = async () => {
    decisions.push(await (shellApprovalHandler?.('rm -rf /tmp/timeout', 'pty-timeout-1') ?? Promise.resolve(false)));
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('run the requested command');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off', shellApprovalTimeoutMs: 5 });
    const frame = transcript.join('');
    expect(decisions).toEqual([{ approved: false, reason: 'timeout' }]);
    expect(frame).toContain("Bash approval timed out · denied");
    expect(frame.lastIndexOf("Bash approval timed out · denied")).toBeGreaterThan(frame.lastIndexOf("Bash approval · Full command"));
  } finally {
    process.stdout.write = output;
  }
});

test('child timeout cancels its request id and overrides a delayed host approval display', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 30, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  const decisions: Array<boolean | ApprovalOutcome> = [];
  duringTurnHook = async () => {
    const pending = shellApprovalHandler?.('rm -rf /tmp/late-reply', 'pty-race-1') ?? Promise.resolve(false);
    await Promise.resolve();
    enqueueReadKey({ name: 'y', ctrl: false, shift: false, raw: 'y' });
    decisions.push(await pending);
    shellApprovalCancelHandler?.('pty-race-1', 'timeout');
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('run the requested command');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const frame = transcript.join('');
    expect(decisions).toEqual([{ approved: true }]);
    expect(frame).toContain("Bash approval timed out · denied");
    expect(frame.lastIndexOf("Bash approval timed out · denied")).toBeGreaterThan(frame.lastIndexOf("Bash command approved"));
  } finally {
    process.stdout.write = output;
  }
});

test('execution-side shell snapshot overrides a stale short-only event set', () => {
  const now = performance.now();
  const staleEvents = new Map([['short', { name: 'Bash' as const, startedAtMonotonicMs: now - (LONG_SHELL_ESC_CONFIRMATION_MS / LONG_SHELL_ESC_CONFIRMATION_MS) }]]);
  expect(nextTuiShellEscDecision(staleEvents, now)).toBe('abort');
  // Source: execution-side snapshot includes a concurrent RunShell whose start frame was delayed in transit.
  const snapshot = new Map<string, { name: 'Bash' | 'RunShell'; startedAtMonotonicMs: number }>(staleEvents);
  snapshot.set('long', { name: 'RunShell', startedAtMonotonicMs: now - LONG_SHELL_ESC_CONFIRMATION_MS });
  expect(nextTuiShellEscDecision(snapshot, now)).toBe('confirm');
});

test('an empty execution-side shell snapshot preserves immediate Esc cancellation', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  duringTurnHook = (signal) => {
    enqueueReadKey({ name: 'escape', ctrl: false, shift: false, raw: '\x1b' });
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('ordinary response without a shell');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const abortedTurn = turnAbortSignals.at(-1);
    expect(abortedTurn).toBeDefined();
    expect(abortedTurn?.aborted).toBe(true);
    expect(transcript.join('')).not.toContain("Confirm stopping turn · default N");
  } finally {
    process.stdout.write = output;
  }
});

test('ELN-TURN-END-STALL: a turn that goes silent with nothing running is stopped like Esc, with a status', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  // The «provider» never answers and never ends; only the stall watchdog can end this turn.
  duringTurnHook = (signal) => new Promise<void>((resolve) => signal.addEventListener('abort', () => {
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    resolve();
  }, { once: true }));
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('this turn will go silent');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off', turnStallLimitMs: 1 });
    const stalledTurn = turnAbortSignals.at(-1);
    expect(stalledTurn?.aborted).toBe(true);
    expect(transcript.join('')).toContain('No output for');
    expect(transcript.join('')).toContain('turn stopped');
  } finally {
    process.stdout.write = output;
  }
});

test('empty Enter keeps the queued turn while a non-shell tool is running', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  let interruptedDuringTool: boolean | null = null;
  duringTurnHook = async (signal) => {
    // The start event has not reached the TUI; the execution-side snapshot must still block interruption.
    mockToolSnapshot = [{ id: 'read-1', name: 'Read' }];
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    for (let tries = 0; tries < 100 && !transcript.join('').includes('1 queued'); tries++) await Bun.sleep(10);
    interruptedDuringTool = signal.aborted;
    toolActivityHandler?.({ phase: 'finish', id: 'read-1', name: 'Read' });
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('first turn', 'queued turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(interruptedDuringTool as boolean | null).toBe(false);
    expect(transcript.join('')).toContain('1 queued');
    expect(transcript.join('')).not.toContain('실행 중인 도구 Read');
  } finally {
    process.stdout.write = output;
  }
});

test('Ctrl+Up recall cancels a pending empty-Enter probe before the child can abort', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  delayedPushNowProbe = true;
  let abortedAfterRecall: boolean | null = null;
  duringTurnHook = async (signal) => {
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    enqueueReadKey({ name: 'up', ctrl: true, shift: false, raw: '\x1b[1;5A' });
    for (let tries = 0; tries < 100 && (!pendingPushNowRequestId || !transcript.join('').includes("1 queued drafts restored")); tries++) await Bun.sleep(10);
    expect(pendingPushNowRequestId).not.toBeNull();
    expect(transcript.join('')).toContain("1 queued drafts restored");
    pushNowResultHandler?.({ requestId: pendingPushNowRequestId!, outcome: 'ready', activeTools: [] });
    await Bun.sleep(20);
    abortedAfterRecall = signal.aborted;
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('first turn', 'queued turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(abortedAfterRecall as boolean | null).toBe(false);
    expect(committedPushNowIds).toEqual([]);
  } finally {
    process.stdout.write = output;
  }
});

test('empty Enter cannot reopen a probe or Ctrl+Up recall after commit until the turn settles', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  let guardedBeforeSettle = false;
  duringTurnHook = async () => {
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    for (let tries = 0; tries < 100 && !transcript.join('').includes('지금 밀어 넣기'); tries++) await Bun.sleep(10);
    enqueueReadKey({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
    enqueueReadKey({ name: 'up', ctrl: true, shift: false, raw: '\x1b[1;5A' });
    for (let tries = 0; tries < 100 && !transcript.join('').includes("Submitting now"); tries++) await Bun.sleep(10);
    guardedBeforeSettle = transcript.join('').includes("Submitting now") && !transcript.join('').includes("1 queued drafts restored");
    enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('first turn', 'queued turn');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(committedPushNowIds).toHaveLength(1);
    expect(requestedPushNowIds).toHaveLength(1); // Source: #36612
    expect(guardedBeforeSettle).toBe(true);
  } finally {
    process.stdout.write = output;
  }
});

test('Enter and Space cycle every available MessageBlock detail tier through the real input loop', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: 'existing fold context', ts: '2026-11-10T00:00:00Z' });
  messageBlocksForTurn = [{
    id: 'entry-fold-cycle', ts: 1, source: 'agent',
    body: { kind: 'thought', text: '원문 본문' },
    detail: { level: 3, summary: 'fold cycle summary', steps: ['detail step'], rawRef: { runId: 'run-1', blockId: 'entry-fold-cycle' } },
  }];
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [
    { name: 'pageup', ctrl: false, shift: false, raw: '\x1b[5~' },
    { name: 'enter', ctrl: false, shift: false, raw: '\r' },
    { name: 'space', ctrl: false, shift: false, raw: ' ' },
    { name: 'f', ctrl: false, shift: false, raw: 'f' },
    { name: 'enter', ctrl: false, shift: false, raw: '\r' },
    { name: 'q', ctrl: true, shift: false, raw: '\x11' },
  ];
  submittedInputs.push('show a foldable thought');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const frame = transcript.join('');
    expect(frame).toContain('▸ thought · fold cycle summary');
    expect(frame).toContain('▾ thought · fold cycle summary');
    expect(frame).toContain('detail step');
    expect(frame).toContain('awaiting raw reference');
  } finally {
    process.stdout.write = output;
  }
}, 10_000);

test('late AgentOutput changes the settled child group from running to completed', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  duringTurnHook = async () => {
    agentEventHandler?.({ phase: 'start', id: 'late-child', description: 'late child' });
    setTimeout(() => {
      appendMessage(session.id, {
        role: 'tool', content: '⚙️ AgentOutput', toolName: 'AgentOutput',
        toolResult: JSON.stringify({ taskId: 'late-child', retrievalStatus: 'success', state: 'done' }),
        ts: new Date().toISOString(),
      });
      backgroundStatusHandler?.(null);
      enqueueReadKey({ name: 'pageup', ctrl: false, shift: false, raw: '\x1b[5~' });
      enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    }, 30);
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('start a background child');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const finalFrame = lastPaintChunk(transcript);
    expect(finalFrame).toContain('done 1');
    expect(finalFrame).not.toContain('running 1');
  } finally {
    process.stdout.write = output;
  }
}, 10_000);

test('basic chat hides child-agent traces and MessageBlock output', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  messageBlocksForTurn = ['one', 'two', 'three'].map((id) => ({
    id: `agent-block-${id}`, ts: 1, source: 'tool' as const,
    body: { kind: 'tool-call' as const, toolCallId: id, title: 'Agent' },
    detail: { level: 1 as const, summary: `child answer ${id}` },
  }));
  messageBlocksForTurn.push(
    { id: 'agent-output-internal', ts: 2, source: 'tool', body: { kind: 'tool-call', toolCallId: 'poll', title: 'AgentOutput' } },
    { id: 'goal-update-internal', ts: 3, source: 'tool', body: { kind: 'tool-call', toolCallId: 'goal', title: 'update_goal' } },
  );
  duringTurnHook = async () => {
    for (const id of ['one', 'two', 'three']) {
      agentEventHandler?.({ phase: 'start', id, description: `child ${id}` });
      appendMessage(session.id, {
        role: 'tool', content: '⚙️ Agent', toolName: 'Agent', toolCallId: id,
        toolResult: JSON.stringify({ output: `child answer ${id}` }), ts: new Date().toISOString(),
      });
      appendMessage(session.id, {
        role: 'tool', content: '⚙️ AgentOutput', toolName: 'AgentOutput',
        toolResult: JSON.stringify({ taskId: id, state: 'done', output: `internal poll ${id}` }), ts: new Date().toISOString(),
      });
      agentEventHandler?.({ phase: 'finish', id, status: 'done' });
    }
    appendMessage(session.id, {
      role: 'tool', content: '⚙️ update_goal', toolName: 'update_goal',
      toolResult: JSON.stringify({ goal: 'private goal text' }), ts: new Date().toISOString(),
    });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' }, { name: 'q', ctrl: true, shift: false, raw: '\x11' });
  submittedInputs.push('start three children');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    const frame = lastPaintChunk(transcript);
    expect(frame).not.toContain('sub-agents');
    expect(frame).not.toContain('Agent(child');
    expect(frame).not.toContain('child answer one');
    expect(frame).not.toContain('internal poll');
    expect(frame).not.toContain('AgentOutput');
    expect(frame).not.toContain('private goal text');
    expect(frame).not.toContain('  \n');
  } finally {
    process.stdout.write = output;
  }
}, 10_000);

describe('src/tui/entry.ts — showNextTui 턴 경계 recorder 배선', () => {
  test('registry routes built-in help at the real input boundary and leaves longer help requests as chat', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        ...Array.from({ length: 6 }, () => ({ name: 'pagedown', ctrl: false, shift: false, raw: '\x1b[6~' })),
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/help');
      await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
      expect(transcript.join('')).toContain('/side · /sidetab — Session/PTY list · /side new · /side kill');
      expect(turnsSeen).toEqual([]);

      transcript.length = 0;
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('도움말 문구를 작성해 줘');
      await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
      expect(turnsSeen).toEqual([session.id]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('registry loads sidetab branch for /side and /sidetab through real input', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/side off', '/sidetab on');
      await showNextTui({ resumeSessionId: session.id, sidetabMode: 'collapsed' });
      const rendered = transcript.join('');
      expect(rendered).toContain("Sidetab off · /side on to enable for this session");
      expect(rendered).toContain("Sidetab on · /side open to open");
      expect(turnsSeen).toEqual([]);
    } finally {
      process.stdout.write = output;
    }
  });

  test('registry dispatches /harness ask and runs to the lazy harness branch without starting a chat turn', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    const harnessCalls: Array<{ command: string; goal: string; aborted: boolean }> = [];
    try {
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/harness ask fix the TUI route');
      await showNextTui({
        resumeSessionId: session.id,
        sidetabMode: 'off',
        harnessRunner: async (command, goal, signal, onLine) => {
          harnessCalls.push({ command, goal, aborted: signal.aborted });
          onLine('하니스 시작됨');
        },
      });
      expect(harnessCalls).toEqual([{ command: 'ask', goal: 'fix the TUI route', aborted: false }]);
      expect(transcript.join('')).toContain('하니스 시작됨');
      expect(turnsSeen).toEqual([]);

      transcript.length = 0;
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/harness runs');
      await showNextTui({
        resumeSessionId: session.id,
        sidetabMode: 'off',
        harnessRunner: async (command, goal, signal, onLine) => {
          harnessCalls.push({ command, goal, aborted: signal.aborted });
          onLine('하니스 조회됨');
        },
      });
      expect(harnessCalls.at(-1)).toEqual({ command: 'runs', goal: '', aborted: false });
      expect(transcript.join('')).toContain('하니스 조회됨');
      expect(turnsSeen).toEqual([]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('right click on an operating sidetab row opens its menu and cancel leaves the row running', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const now = Date.now();
    upsertPtyManifest({ id: 'agent:menu-target', kind: 'agent', cmd: 'agent', nickname: 'MENU_TARGET',
      purpose: `next-tui-sidetab:${session.id}`,
      startedAt: now, now, ptyPid: 81031 });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'mouse', ctrl: false, shift: false, raw: '', mouse: { type: 'right-click', row: 4, col: 2 } },
        { name: 'mouse', ctrl: false, shift: false, raw: '', mouse: { type: 'release', row: 4, col: 2 } },
        { name: '', ctrl: false, shift: false },
        { name: '3', ctrl: false, shift: false, raw: '3' },
        { name: 'n', ctrl: false, shift: false, raw: 'n' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/side all');
      await showNextTui({ resumeSessionId: session.id, sidetabMode: 'collapsed' });
      const rendered = transcript.join('');
      expect(rendered).toContain('Open here');
      expect(rendered).toContain('Rename');
      expect(rendered).toContain('Close');
      expect(rendered).toContain("Confirm stopping PTY");
      expect(rendered).toContain("PTY stop cancelled");
      expect(listPtyManifestRows().some((row) => row.id === 'agent:menu-target')).toBe(true);
    } finally {
      process.stdout.write = output;
      removePtyManifest('agent:menu-target');
    }
  }, 10_000);

  test('registry-loaded /harness rejects unsupported commands without invoking the CLI or chat', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    let runnerCalls = 0;
    try {
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/harness implement');
      await showNextTui({
        resumeSessionId: session.id,
        sidetabMode: 'off',
        harnessRunner: async () => { runnerCalls += 1; },
      });
      expect(transcript.join('')).toContain('Usage: /harness ask <goal> · /harness runs');
      expect(runnerCalls).toBe(0);
      expect(turnsSeen).toEqual([]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('Escape aborts a running registry-loaded /harness command', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    let cancelled = false;
    try {
      keys.push(
        { name: 'enter', ctrl: false, shift: false, raw: '\r' },
        { name: 'escape', ctrl: false, shift: false, raw: '\x1b' },
        { name: 'q', ctrl: true, shift: false, raw: '\x11' },
      );
      submittedInputs.push('/harness ask cancel me');
      await showNextTui({
        resumeSessionId: session.id,
        sidetabMode: 'off',
        harnessRunner: async (_command, _goal, signal) => {
          await new Promise<void>((resolve) => signal.addEventListener('abort', () => {
            cancelled = signal.aborted;
            resolve();
          }, { once: true }));
          throw new Error('하니스 호출을 취소했습니다');
        },
      });
      expect(cancelled).toBe(true);
      expect(transcript.join('')).toContain("Harness cancelled");
      expect(turnsSeen).toEqual([]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('추가 상태 행이 있어도 그래프 진행 줄과 입력 커서가 같은 화면 행을 쓰지 않는다', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 6, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    mockBackgroundLine = '[graph] triage ok · failed start';
    duringTurnHook = () => selfHealthListener?.({
      sessionId: session.id,
      capturedAt: Date.now(),
      line: '설치·자격 상태 관측',
      source: 'checkout',
      runningSha: null,
      installedSha: null,
      errorCount: 0,
      representativeError: null,
      creditSource: null,
      creditKnown: false,
    });
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('관측 행 배치');
    mockLocalChatTurnResult = { goalComplete: false, goalStopReason: 'max_turns' };
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    try {
      await showNextTui({ resumeSessionId: session.id, sidetabMode: 'collapsed' });
      const rendered = transcript.join('').split('\x1b[H\x1b[2J').at(-1) ?? '';
      const promptCursors = [...rendered.matchAll(/\x1b\[(\d+);(\d+)H\x1b\[\?25h/g)].map((match) => Number(match[1]));
      expect(rendered).toContain(mockBackgroundLine!);
      expect(promptCursors.length).toBeGreaterThan(0);
      expect(Math.max(...promptCursors)).toBeLessThanOrEqual(6);
      const screenLines = rendered.split('\n');
      const statusRow = screenLines.findIndex((line) => line.includes(mockBackgroundLine!));
      expect(statusRow).toBeGreaterThanOrEqual(0);
      expect(statusRow + 1).not.toBe(Math.max(...promptCursors));
      expect(screenLines.some((line) => line.includes('Turn cap reached'))).toBe(true);
      expect(screenLines.some((line) => line.includes('설치·자격 상태 관측'))).toBe(false);
      await Bun.sleep(450);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('/side workspaces enter toggles a workspace group without attaching its parent row', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const original = createSession({ source: 'tui' });
    const target = createSession({ source: 'tui' });
    setActiveSessionId(original.id);
    const now = Date.now();
    upsertPtyManifest({
      id: 'tui:81020', kind: 'tui', cmd: 'elanous', purpose: `next-tui-sidetab:${target.id}`,
      startedAt: now, now, ptyPid: 81020, identity: { spaceId: 'mission-space', spaceKind: 'solve-mission' },
    });
    updatePtyManifestSession('tui:81020', target.id, now);
    upsertPtyManifest({
      id: 'agent:workspace-child', kind: 'agent', cmd: 'agent', nickname: 'WORKSPACE_CHILD',
      startedAt: now, now, ptyPid: 81021,
      identity: { spaceId: 'mission-space', spaceKind: 'solve-mission', parentPtyId: 'tui:81020' },
    });
    const output = process.stdout.write;
    const originalLog = debug.log;
    const attachRequests: unknown[] = [];
    debug.log = ((category: string, event: string, data?: unknown) => {
      if (category === 'sidetab.remote' && event === 'attach-request') attachRequests.push(data);
      return originalLog.call(debug, category, event, data);
    }) as typeof debug.log;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('/side workspaces');
    try {
      await showNextTui({ resumeSessionId: original.id });
      const workspaceFrames = replayPaintWrites(transcript).filter((frame) => frame.includes('Mission ·'));
      expect(workspaceFrames.some((frame) => !frame.includes('WORKSPACE_CHILD'))).toBe(true);
      expect(workspaceFrames.some((frame) => frame.includes('WORKSPACE_CHILD'))).toBe(true);
      expect([...workspaceFrames].reverse().find((frame) => frame.includes('Mission ·'))).not.toContain('WORKSPACE_CHILD');
      expect(attachRequests).toEqual([]);
    } finally {
      debug.log = originalLog;
      process.stdout.write = output;
      removePtyManifest('tui:81020');
      removePtyManifest('agent:workspace-child');
    }
  }, 10_000);

  test('/side workspaces에서 매니페스트 PTY 멤버를 고르면 기존 세션 전환 경로를 탄다', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const original = createSession({ source: 'tui' });
    const target = createSession({ source: 'tui' });
    setActiveSessionId(original.id);
    appendMessage(target.id, { role: 'assistant', content: 'WORKSPACE_SWITCH_TARGET_MARKER', replyFinal: true, ts: new Date().toISOString() });
    const now = Date.now();
    upsertPtyManifest({
      id: 'tui:81001', kind: 'tui', cmd: 'elanous', purpose: `next-tui-sidetab:${target.id}`,
      startedAt: now, now, ptyPid: 81001, identity: { spaceId: 'mission-space', spaceKind: 'solve-mission' },
    });
    updatePtyManifestSession('tui:81001', target.id, now);
    upsertPtyManifest({
      id: 'agent:mission-member', kind: 'agent', cmd: 'agent', nickname: 'MISSION_MEMBER',
      startedAt: now + 1, now: now + 1, ptyPid: 81002,
      identity: { spaceId: 'mission-space', spaceKind: 'solve-mission', parentPtyId: 'tui:81001' },
    });
    upsertPtyManifest({
      id: 'agent:all-only', kind: 'agent', cmd: 'agent', nickname: 'ALL_ONLY',
      startedAt: now + 2, now: now + 2, ptyPid: 81003, identity: { parentPtyId: 'tui:81001' },
    });
    const output = process.stdout.write;
    const originalLog = debug.log;
    const attachRequests: unknown[] = [];
    debug.log = ((category: string, event: string, data?: unknown) => {
      if (category === 'sidetab.remote' && event === 'attach-request') attachRequests.push(data);
      return originalLog.call(debug, category, event, data);
    }) as typeof debug.log;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'down', ctrl: false, shift: false, raw: '' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'down', ctrl: false, shift: false, raw: '' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: '\\', ctrl: true, shift: false, raw: '\x1c' },
      { name: 's', ctrl: false, shift: false, raw: 's' },
      { name: 'escape', ctrl: false, shift: false, raw: '\x1b' },
      { name: 'up', ctrl: false, shift: false, raw: '' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: '\\', ctrl: true, shift: false, raw: '\x1c' },
      { name: 'x', ctrl: false, shift: false, raw: 'x' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('/side workspaces', '/side all');
    try {
      await showNextTui({ resumeSessionId: original.id });
      const { getActiveSessionId } = await import('../session/index.js');
      expect(getActiveSessionId()).toBe(target.id);
      expect(attachRequests).toContainEqual({ ptyId: 'agent:mission-member', host: null });
      expect(transcript.join('')).toContain('Mission ·');
      expect(transcript.join('')).toContain("Session switched");
      const workspaceFrame = transcript.find((frame) => frame.includes('Mission ·'));
      expect(workspaceFrame).toBeDefined();
      expect(workspaceFrame).not.toContain('ALL_ONLY');
      const allFrame = [...transcript].reverse().find((frame) => frame.includes('ALL_ONLY'));
      expect(allFrame).toContain('ALL_ONLY');
      expect(transcript.join('')).toContain('WORKSPACE_SWITCH_TARGET_MARKER');
    } finally {
      debug.log = originalLog;
      process.stdout.write = output;
      removePtyManifest('tui:81001');
      removePtyManifest('agent:mission-member');
      removePtyManifest('agent:all-only');
    }
  }, 10_000);

  test('sidetab session switch during a turn waits for that turn before changing sessions', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const original = createSession({ source: 'tui' });
    const target = createSession({ source: 'tui' });
    setActiveSessionId(original.id);
    appendMessage(target.id, { role: 'assistant', content: 'NL_SWITCH_TARGET_MARKER', replyFinal: true, ts: new Date().toISOString() });
    const now = Date.now();
    upsertPtyManifest({
      id: 'tui:81000', kind: 'tui', cmd: 'elanous', purpose: `next-tui-sidetab:${target.id}`,
      startedAt: now, now, ptyPid: 81000,
    });
    updatePtyManifestSession('tui:81000', target.id, now);
    let duringTurnSessionId: string | null | undefined;
    let switchResult: unknown;
    duringTurnHook = async () => {
      expect(nextSidetabHandler).not.toBeNull();
      switchResult = await nextSidetabHandler!({ action: 'switch', target: 'tui:81000' });
      const { getActiveSessionId } = await import('../session/index.js');
      duringTurnSessionId = getActiveSessionId();
    };
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    // Keep the sidetab available but collapsed so Enter submits the fake turn;
    // duringTurnHook exercises the host handler while that turn is active.
    submittedInputs.push('ordinary active turn');
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await showNextTui({ resumeSessionId: original.id, sidetabMode: 'collapsed' });
      const { getActiveSessionId } = await import('../session/index.js');
      expect(switchResult).toEqual({ ok: true, action: 'switch', target: 'tui:81000', scheduled: 'after-turn' });
      expect(duringTurnSessionId).toBe(original.id);
      expect(getActiveSessionId()).toBe(target.id);
      expect(transcript.join('')).toContain("Session switched");
      expect(transcript.join('')).toContain('NL_SWITCH_TARGET_MARKER');
      // Let the recorder's delayed close emit finish before the next test installs its capture hook.
      await Bun.sleep(450);
    } finally {
      process.stdout.write = output;
      removePtyManifest('tui:81000');
    }
  }, 10_000);

  test('한 턴에 시작·첫 응답 경계가 같은 세션 키로 닫히고 다른 세션 경계는 0건', async () => {
    captured.length = 0;
    debug.log = captureDebugLog;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('경계 관측 턴');
    const session = createSession();
    const turnSessionKey = session.id;
    await showNextTui({ resumeSessionId: turnSessionKey });
    // 닫힌 턴의 줄은 박동 두 번 뒤에 emit 된다(turn-start-segments close) — 실제 타이머만큼 기다린다.
    await Bun.sleep(400);
    expect(turnsSeen).toEqual([turnSessionKey]);
    expect(captured.length).toBe(1); // 한 줄
    const line = captured[0]!;
    expect(line.data.key).toBe(turnSessionKey); // 같은 세션 키로 닫힘
    expect(line.data.endedBy).toBe('stream-open'); // 첫 응답 경계
    expect(line.data.order.at(-1)).toBe('stream-open'); // 닫는 경계가 첫 응답 경계다
    // 시간은 recorder 가 남긴 줄 «자체» 의 칸으로 잰다(캡처 훅이 만든 시각이 아니다 — r3 GOODHART 지적).
    const streamOpenMs = line.data.segmentsMs['stream-open'];
    expect(typeof streamOpenMs).toBe('number'); // 첫 응답 경계 덩어리가 시계 값을 실었다
    expect(streamOpenMs).toBeGreaterThanOrEqual(0);
    expect(line.data.totalMs).toBeGreaterThanOrEqual(0);
    expect(line.data.totalMs).toBe(Object.values(line.data.segmentsMs).reduce((a, b) => Math.round((a + b) * 10) / 10, 0));
    expect(line.data.closedAfterMs).toBeGreaterThanOrEqual(line.data.totalMs); // stream-open 이면 같거나 크다
    expect(captured.filter((l) => l.data.key !== turnSessionKey).length).toBe(0); // 다른 세션 경계 0건
  }, 10_000);

  test.each([false, true])('Next TUI stderr stays in explicit log/debug and outside basic chat (detail=%s)', async (showLog) => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    const errorOutput = process.stderr.write;
    const debugWrite = debug.log;
    const stderrWrites: string[] = [];
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    process.stderr.write = ((chunk: string | Uint8Array) => {
      stderrWrites.push(Buffer.from(chunk).toString('utf8'));
      return true;
    }) as typeof process.stderr.write;
    debug.log = ((category: string, event: string, data?: unknown) => {
      if (category === 'tui.cli-stderr' && event === 'captured') {
        cliStderrEvents.push({ data: data as (typeof cliStderrEvents)[number]['data'] });
      }
      return debugWrite.call(debug, category, event, data);
    }) as typeof debug.log;
    const raw = Buffer.from('fatal: synthetic git failure\n');
    duringTurnHook = () => {
      writeCliStderr({ source: 'git', exitCode: 128, raw });
      process.stderr.write('PRIVATE runtime diagnostic\n');
    };
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
    );
    keysAfterTurn = [
      ...(showLog ? [{ name: 'pageup', ctrl: false, shift: false, raw: '\x1b[5~' }] : []),
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    ];
    submittedInputs.push('stderr 격리 확인');
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      const rendered = transcript.join('');
      expect(rendered).not.toContain('요청을 처리하지 못했습니다.');
      if (showLog) {
        expect(rendered).toContain('[git stderr · rc=128] fatal: synthetic git failure');
        expect(rendered).toContain('PRIVATE runtime diagnostic');
      } else {
        expect(rendered).not.toContain('synthetic git failure');
        expect(rendered).not.toContain('PRIVATE runtime diagnostic');
      }
      expect(replayPaintWrites(transcript).at(-1)).toContain('❯ ');
      expect(stderrWrites).toEqual([]);
      expect(cliStderrEvents).toHaveLength(1);
      expect(cliStderrEvents[0]?.data.rawBase64).toBe(raw.toString('base64'));
      expect(cliStderrEvents[0]?.data.byteLength).toBe(raw.length);

      // The Next TUI releases its temporary sink; ordinary callers still use process.stderr.
      duringTurnHook = null;
      writeCliStderr({ source: 'gh', exitCode: 0, raw: Buffer.from('outside TUI') });
      expect(stderrWrites).toEqual(['outside TUI']);
    } finally {
      debug.log = debugWrite;
      process.stdout.write = output;
      process.stderr.write = errorOutput;
    }
  }, 10_000);

  test('Next /term 입력은 가짜 세션 레지스트리로 help·list·status만 읽고 mutation은 거부한다', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const sessions = [
      { id: 'pty_12345678', title: 'shell-a', kind: 'shell', status: 'running' as const },
      { id: 'pty_87654321', title: 'shell-b', kind: 'shell', status: 'exited' as const },
    ];
    let listCalls = 0;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('/term help', '/term list', '/terminal status', '/terminal matrix', '/term spawn', '/term kill pty_12345678');
    try {
      await showNextTui({
        resumeSessionId: createSession().id,
        termSessions: { list: () => { listCalls += 1; return sessions; } },
      });
      const rendered = transcript.join('');
      expect(rendered).toContain('/term help');
      expect(rendered).toContain('pty_12345678'.slice(-8));
      expect(rendered).toContain('live 1 · exited 1');
      expect(rendered).toContain('pty_87654321');
      expect(rendered).toContain('unknown');
      expect(rendered).toContain('Unsupported /term command in Next TUI: spawn');
      expect(rendered).toContain('Unsupported /term command in Next TUI: kill');
      expect(listCalls).toBe(3);
      expect(turnsSeen).toEqual([]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('plugin phrase uses wizard proposal and saves only after explicit confirmation', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const originalFetch = globalThis.fetch;
    const requests: Array<{ path: string; body: unknown }> = [];
    let failFirstSave = true;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path !== '/v1/graphs/wizard' && path !== '/v1/graphs') return new Response(null, { status: 404 }); // not-policy: unknown fake endpoints return HTTP not found.
      const body = JSON.parse(String(init?.body ?? '{}')) as unknown;
      requests.push({ path, body });
      if (path === '/v1/graphs/wizard') {
        return Response.json({ ok: true, id: 'plugin-fixture', yaml: 'name: fixture', summary: 'CSV 내보내기' });
      }
      if (failFirstSave) {
        failFirstSave = false;
        return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
      }
      return new Response(JSON.stringify({ saved: true, id: 'plugin-fixture' }), { status: 201 });
    }) as typeof fetch;
    setResolveDaemonEndpointForTest(() => ({
      baseUrl: 'http://nexus.test', healthUrl: 'http://nexus.test/v1/health',
      pwaUrl: 'http://nexus.test', source: 'lifecycle',
    }));
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('CSV를 내보내는 플러그인', '생각해 볼게요', '네', '네');
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      const rendered = transcript.join('');
      expect(rendered).toContain('Draft: CSV 내보내기');
      expect(rendered).toContain('name: fixture');
      expect(rendered).toContain('저장 여부를 “네” 또는 “아니오”로 답해 주세요.');
      expect(rendered).toContain('Draft preserved.');
      expect(rendered).toContain('플러그인 저장 완료: plugin-fixture');
      expect(requests).toEqual([
        { path: '/v1/graphs/wizard', body: { prompt: 'CSV를 내보내는 플러그인' } },
        { path: '/v1/graphs', body: { id: 'plugin-fixture', yaml: 'name: fixture' } },
        { path: '/v1/graphs', body: { id: 'plugin-fixture', yaml: 'name: fixture' } },
      ]);
      expect(turnsSeen).toEqual([]);
    } finally {
      setResolveDaemonEndpointForTest(null);
      globalThis.fetch = originalFetch;
      process.stdout.write = output;
    }
  }, 10_000);

  test('registry commands remain available while plugin wizard confirmation is pending', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname;
      if (path !== '/v1/graphs/wizard' && path !== '/v1/graphs') return new Response(null, { status: 404 }); // not-policy: unknown fake endpoints return HTTP not found.
      requests.push(path);
      return Response.json({ ok: true, id: 'pending-plugin', yaml: 'name: pending', summary: '초안' });
    }) as typeof fetch;
    setResolveDaemonEndpointForTest(() => ({
      baseUrl: 'http://nexus.test', healthUrl: 'http://nexus.test/v1/health',
      pwaUrl: 'http://nexus.test', source: 'lifecycle',
    }));
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('CSV를 내보내는 플러그인', '/session new');
    try {
      await showNextTui({ resumeSessionId: session.id });
      expect(getActiveSessionId()).not.toBe(session.id);
      expect(requests).toEqual(['/v1/graphs/wizard']);
      expect(turnsSeen).toEqual([]);
    } finally {
      setResolveDaemonEndpointForTest(null);
      globalThis.fetch = originalFetch;
      process.stdout.write = output;
    }
  });

  test('Next /help 화면에 Commands와 사용 가능한 Keys 절을 표시한다', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      ...Array.from({ length: 6 }, () => ({ name: 'pagedown', ctrl: false, shift: false, raw: '\x1b[6~' })),
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('/help');
    const testRoute: NextTuiRoute = {
      id: 'test.auto-help', action: 'command', slash: ['/newly-added'], slashPrefixes: [], phrases: [],
      roles: ['human'], minimumMaturity: 'stable', requiredFlags: [], helpSummary: '새 경로',
    };
    const mutableRegistry = NEXT_TUI_ROUTE_REGISTRY as NextTuiRoute[];
    mutableRegistry.push(testRoute);
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      expect(transcript.join('')).toContain('Commands');
      expect(transcript.join('')).toContain('Keys');
      expect(transcript.join('')).toContain('/signals — Check signals');
      expect(transcript.join('')).toContain('/help · /help next — Command and key guide');
      expect(transcript.join('')).toContain('/new · /clear · /session new — New chat');
      expect(transcript.join('')).toContain('/model · /provider — fast|normal|deep · /provider alias');
      expect(transcript.join('')).toContain('/side new · /side kill');
      expect(transcript.join('')).toContain('/term help is read-only');
      expect(transcript.join('')).toContain('/newly-added — 새 경로');
      expect(transcript.join('')).toContain('PgUp/PgDn');
      expect(transcript.join('')).toContain("Ctrl+Q quit");
      expect(transcript.join('')).toContain('Enter on empty input=attach');
      expect(transcript.join('')).toContain('New PTY: s shell · e elanous · c codex subscribe · l claude code subscribe');
      expect(transcript.join('')).toContain('PTY detach: Ctrl+\\ then d');
    } finally {
      mutableRegistry.pop();
      process.stdout.write = output;
    }
  }, 10_000);

  test('/now paints a pending frame and accepts Ctrl+Q while the worker scan is outstanding', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('/now');
    try {
      await showNextTui({ resumeSessionId: createSession().id, sidetabMode: 'off' });
      expect(transcript.join('')).toContain('Loading current context…');
      expect(transcript.join('')).toContain('Current-context query cancelled');
      expect(turnsSeen).toEqual([]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('/model choice reaches the shared resolver on the next submitted CORE turn', async () => {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push('/model deep', '다음 턴');
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      expect(transcript.join('')).toContain("Model: deep · applies next turn");
      expect(turnTiersSeen).toEqual([{ tier: 'best', source: 'session-override' }]);
    } finally {
      process.stdout.write = output;
    }
  }, 10_000);

  test('실제 입력 경로에서 /new·/resume·종료가 활성 loop 타이머를 해제한다', async () => {
    loopEvents.length = 0;
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const resumeTarget = createSession({ source: 'tui' });
    const starting = createSession({ source: 'tui' });
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const originalAutoturn = process.env.ELANOUS_TUI_AUTOTURN;
    const savedLog = debug.log;
    const timerHost = globalThis as unknown as {
      setInterval: typeof globalThis.setInterval;
      clearInterval: typeof globalThis.clearInterval;
    };
    timerHost.setInterval = ((callback: () => void, delayMs = 0) => {
      const timer: FakeInterval = { callback, delayMs, active: true };
      fakeIntervals.push(timer);
      return timer as unknown as ReturnType<typeof setInterval>;
    }) as typeof timerHost.setInterval;
    timerHost.clearInterval = ((handle: ReturnType<typeof setInterval>) => {
      (handle as unknown as FakeInterval).active = false;
    }) as typeof timerHost.clearInterval;
    process.env.ELANOUS_TUI_AUTOTURN = '0';
    debug.log = ((category: string, event: string, data?: unknown) => {
      if (category === 'dashboard.loop') loopEvents.push({ event, data });
      return savedLog.call(debug, category, event, data);
    }) as typeof debug.log;
    keys.push(
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'enter', ctrl: false, shift: false, raw: '\r' },
      { name: 'q', ctrl: true, shift: false, raw: '\x11' },
    );
    submittedInputs.push(
      '/loop 17s stale-before-new',
      '/new',
      '/loop 17s stale-before-resume',
      `/resume ${resumeTarget.id.slice(0, 8)}`,
      '/loop 17s stale-after-exit',
    );
    // Tick once before /new and /resume to prove each loop was armed; tick again after each
    // transition and after exit to prove the prior timer was actually unsubscribed.
    readKeyTicks.push(0, 1, 1, 1, 1, 0);
    try {
      await showNextTui({ resumeSessionId: starting.id });
      const loopTimers = fakeIntervals.filter((timer) => timer.delayMs === 17_000);
      expect(loopTimers).toHaveLength(3);
      expect(timerSnapshots[1]).toEqual([true]); // first loop active before /new
      expect(timerSnapshots[2]).toEqual([false]); // /new cleared first loop before next command
      expect(timerSnapshots[3]).toEqual([false, true]); // second loop active before /resume
      expect(timerSnapshots[4]).toEqual([false, false]); // /resume cleared second loop before next command
      expect(loopTimers.every((timer) => !timer.active)).toBe(true); // /new, /resume, and TUI exit
    } finally {
      debug.log = savedLog;
      timerHost.setInterval = originalSetInterval;
      timerHost.clearInterval = originalClearInterval;
      if (originalAutoturn === undefined) delete process.env.ELANOUS_TUI_AUTOTURN;
      else process.env.ELANOUS_TUI_AUTOTURN = originalAutoturn;
    }
  }, 10_000);

  test('SIM-TUI resumes without duplicate events and stops safely if its world disappears', async () => {
    const root = isolatedTestStateRoot;
    if (!root) throw new Error('entry test state root was not initialized');
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    const timerHost = globalThis as unknown as { setInterval: typeof globalThis.setInterval; clearInterval: typeof globalThis.clearInterval };
    const output = process.stdout.write;
    try {
      timerHost.setInterval = ((callback: () => void, delayMs = 0) => {
        const timer: FakeInterval = { callback, delayMs, active: true };
        fakeIntervals.push(timer);
        return timer as unknown as ReturnType<typeof setInterval>;
      }) as typeof timerHost.setInterval;
      timerHost.clearInterval = ((handle: ReturnType<typeof setInterval>) => {
        (handle as unknown as FakeInterval).active = false;
      }) as typeof timerHost.clearInterval;
      process.env.ELANOUS_SIM_WORLD_ID = 'watched-world';
      Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
      Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
      Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
      const worldRoot = join(root, 'sim', 'watched-world');
      mkdirSync(worldRoot, { recursive: true, mode: 0o700 });
      const world = {
        id: 'watched-world',
        root: worldRoot,
        spec: { world: 'watched-world', seed: 1, devices: ['fake-clock'], events: [] },
        networkEvents: [],
      };
      mock.module('../ux-sim/world.js', () => ({
        ...uxSimWorldOriginal,
        loadWorld: () => world,
      }));
      const legacyAt = '2026-11-06T16:00:00.000Z';
      writeFileSync(join(world.root, 'watch-events.jsonl'), [
        { runId: 'legacy-run', at: legacyAt, event: 'old-node', verdict: 'passed' },
        { id: 'old-run:1', runId: 'old-run', sequence: 1, at: legacyAt, event: 'duplicate-node', verdict: 'passed' },
        { id: 'old-run:1', runId: 'old-run', sequence: 1, at: legacyAt, event: 'duplicate-node', verdict: 'passed' },
      ].map((row) => JSON.stringify(row)).join('\n') + '\n', { mode: 0o600 });
      const session = createSession({ source: 'tui', title: 'SIM-TUI watched-world' });
      appendMessage(session.id, { role: 'assistant', content: `SIM · [${legacyAt}] legacy-run · old-node · passed`, ts: legacyAt });
      appendMessage(session.id, { role: 'assistant', content: `SIM · [${legacyAt}] old-run#1 · duplicate-node · passed`, ts: legacyAt });
      appendSimWorldWatchEvents(world, 'run-sim-tui', [
        { event: 'release-node', verdict: 'passed' },
        { event: 'release-node', verdict: 'passed' },
      ]);
      process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
      const driveOneFrame = async (deleteWorld = false): Promise<void> => {
        if (deleteWorld) beforeFakeTimerTick = () => rmSync(world.root, { recursive: true, force: true });
        keys.push({ name: 'x', ctrl: false, shift: false, raw: 'x' }, { name: 'q', ctrl: true, shift: false, raw: '\x11' });
        readKeyTicks.push(1, 0);
        await showNextTui({ resumeSessionId: session.id, sidetabMode: 'collapsed' });
      };
      await driveOneFrame();
      expect(loadSession(session.id)?.messages.filter((message) => typeof message.content === 'string' && message.content.includes('release-node · passed'))).toHaveLength(2);
      expect(loadSession(session.id)?.messages.filter((message) => typeof message.content === 'string' && message.content.includes('legacy-run · old-node · passed'))).toHaveLength(1);
      expect(loadSession(session.id)?.messages.filter((message) => typeof message.content === 'string' && message.content.includes('duplicate-node · passed'))).toHaveLength(2);
      await driveOneFrame();
      expect(loadSession(session.id)?.messages.filter((message) => typeof message.content === 'string' && message.content.includes('release-node · passed'))).toHaveLength(2);
      expect(loadSession(session.id)?.messages.filter((message) => typeof message.content === 'string' && message.content.includes('duplicate-node · passed'))).toHaveLength(2);
      await driveOneFrame(true);
      expect(transcript.join('')).toContain("SIM observation stopped");
    } finally {
      process.stdout.write = output;
      timerHost.setInterval = originalSetInterval;
      timerHost.clearInterval = originalClearInterval;
    }
  }, 10_000);
});

// GOAL d0f18e35870f4714 — /signals(관측 전용). Next 소유 handler가 실제 defaultControlSignalObserver
// 싱글턴의 읽기 API(list·latest·countsByKind)만 소비한다. 시드 신호는 아래 setup 에서만
// defaultControlSignalBus.emit 으로 발행한다 — clear·emit·observer mutation 은 생산 코드에 없다.
describe('src/tui/entry.ts — /signals 관측(읽기 전용) 슬래시', () => {
  type SeedSignal = { kind: string; urgency: ControlSignal['urgency']; sessionId: string; createdAt: string };

  // 싱글턴이 먼저 버스를 구독한 뒤에 발행해야 관측된다(구독 이전 발행은 잡히지 않는다).
  function seedSignals(seeds: SeedSignal[]): void {
    _resetDefaultControlSignalBusForTesting();
    _resetDefaultControlSignalObserverForTesting();
    defaultControlSignalObserver();
    for (const seed of seeds) {
      defaultControlSignalBus().emit({
        kind: seed.kind,
        urgency: seed.urgency,
        source: 'system',
        createdAt: seed.createdAt,
        scope: { sessionId: seed.sessionId },
      });
    }
  }

  function stageNextTuiSession(submits: string[]): () => void {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      transcript.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    for (const submit of submits) {
      keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
      submittedInputs.push(submit);
    }
    keys.push({ name: 'q', ctrl: true, shift: false, raw: '\x11' });
    return () => {
      process.stdout.write = output;
    };
  }

  afterEach(() => {
    _resetDefaultControlSignalBusForTesting();
    _resetDefaultControlSignalObserverForTesting();
  });

  test('/signals help·status·latest·list transcript가 실제 default observer를 거쳐 뜬다', async () => {
    seedSignals([
      { kind: 'user-input-failure', urgency: 'normal', sessionId: 'seed-a', createdAt: '2026-10-23T22:13:20.000Z' },
      { kind: 'provider-credential', urgency: 'normal', sessionId: 'seed-a', createdAt: '2026-10-23T22:13:21.000Z' },
    ]);
    const restore = stageNextTuiSession(['/signals help', '/signals status', '/signals latest', '/signals list']);
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      const rendered = transcript.join('');
      expect(rendered).toContain('❯ /signals help');
      expect(rendered).toContain('usage: /signals [help|status|latest|list [kind]]');
      expect(rendered).toContain('2 signals total · 2 kinds');
      expect(rendered).toContain('provider-credential ×1');
      expect(rendered).toContain('user-input-failure ×1');
      expect(rendered).toContain('❯ /signals latest');
      expect(rendered).toContain('[normal] provider-credential · 22:13:21 · session seed-a');
      expect(rendered).toContain('❯ /signals list (2)');
      expect(rendered).toContain('[normal] user-input-failure · 22:13:20');
    } finally {
      restore();
    }
  }, 10_000);

  test('/signals list <kind> 필터는 해당 종류만 보여준다', async () => {
    seedSignals([
      { kind: 'user-input-failure', urgency: 'normal', sessionId: 'seed-b', createdAt: '2026-10-23T22:13:20.000Z' },
      { kind: 'provider-credential', urgency: 'normal', sessionId: 'seed-b', createdAt: '2026-10-23T22:13:21.000Z' },
    ]);
    const restore = stageNextTuiSession(['/signals list user-input-failure']);
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      const rendered = transcript.join('');
      expect(rendered).toContain('❯ /signals list user-input-failure (1)');
      expect(rendered).toContain('[normal] user-input-failure · 22:13:20');
      expect(rendered).not.toContain('provider-credential');
    } finally {
      restore();
    }
  }, 10_000);

  test('빈 observer 상태의 status·latest·list는 빈 결과를 보여준다', async () => {
    seedSignals([]);
    const restore = stageNextTuiSession(['/signals status', '/signals latest', '/signals list']);
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      const rendered = transcript.join('');
      expect(rendered).toContain('No signals observed (0 total)');
      expect(rendered).toContain('No latest signal');
      expect(rendered).toContain('❯ /signals list (0)');
    } finally {
      restore();
    }
  }, 10_000);

  test('/signals clear·emit은 out of scope 로 거절되고 관측 기록은 불변이다', async () => {
    seedSignals([
      { kind: 'user-input-failure', urgency: 'normal', sessionId: 'seed-c', createdAt: '2026-10-23T22:13:20.000Z' },
    ]);
    const restore = stageNextTuiSession(['/signals clear', '/signals emit 안녕', '/signals bogus', '/signals list']);
    try {
      await showNextTui({ resumeSessionId: createSession().id });
      const rendered = transcript.join('');
      expect(rendered).toContain('out of scope — /signals is observation only');
      expect(rendered).toContain('unknown subcommand: bogus');
      expect(rendered).toContain('❯ /signals list (1)'); // clear·emit 시도 뒤에도 관측 기록은 불변
      expect(rendered).toContain('[normal] user-input-failure · 22:13:20');
    } finally {
      restore();
    }
  }, 10_000);
});

// R-TST23 — file-scope teardown follows every test-local mock.module so the
// process-wide Bun module registry ends on the original implementations.
afterAll(async () => {
  mock.module('../tui.js', () => restoreTui);
  mock.module('../tui-client/local-chat-turn.js', () => restoreLocalChatTurn);
  mock.module('../instance/spawn-elanous.js', () => restoreSpawnElanous);
  mock.module('../tui-client/local-provider-command.js', () => restoreLocalProviderCommand);
  mock.module('./input/composer.js', () => restoreComposer);
  mock.module('./chat/background-job-status.js', () => restoreBackgroundJobStatus);
  mock.module('./chat/execution-badge.js', () => restoreExecutionBadge);
  mock.module('../ux-sim/world.js', () => restoreUxSimWorld);

  await expectOriginalModuleExports(await import('../tui.js'), restoreTui);
  await expectOriginalModuleExports(await import('../tui-client/local-chat-turn.js'), restoreLocalChatTurn);
  await expectOriginalModuleExports(await import('../instance/spawn-elanous.js'), restoreSpawnElanous);
  await expectOriginalModuleExports(await import('../tui-client/local-provider-command.js'), restoreLocalProviderCommand);
  await expectOriginalModuleExports(await import('./input/composer.js'), restoreComposer);
  await expectOriginalModuleExports(await import('./chat/background-job-status.js'), restoreBackgroundJobStatus);
  await expectOriginalModuleExports(await import('./chat/execution-badge.js'), restoreExecutionBadge);
  await expectOriginalModuleExports(await import('../ux-sim/world.js'), restoreUxSimWorld);
});

test('basic Next TUI renders Write target activity while the answer is still pending', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: 'write the ticketing page', ts: new Date().toISOString() });
  let foldedFrame = '';
  let expandedFrame = '';
  let finishedFrame = '';
  let detailsPainted: (() => void) | undefined;
  const expanded = new Promise<void>((resolve) => { detailsPainted = resolve; });
  duringTurnHook = async () => {
    toolActivityHandler?.({ phase: 'start', id: 'write-page', name: 'Write', target: 'ticketing.html' });
    toolActivityHandler?.({ phase: 'start', id: 'read-page', name: 'read_file', target: 'architecture.md' });
    toolActivityHandler?.({ phase: 'start', id: 'build-page', name: 'Bash', target: 'bun run build' });
    toolActivityHandler?.({ phase: 'start', id: 'publish-page', name: 'app.publish@1' });
    foldedFrame = transcript.join('');
    enqueueReadKey({ name: 'o', ctrl: true, shift: false, raw: '\x0f' });
    await expanded;
    expandedFrame = transcript.join('');
    toolActivityHandler?.({ phase: 'finish', id: 'write-page', name: 'Write' });
    finishedFrame = transcript.join('');
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('write the ticketing page');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    const text = String(chunk);
    transcript.push(text);
    if (text.includes('Write(ticketing.html)')) detailsPainted?.();
    return true;
  }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off', compactHeight: 18 });
    expect(foldedFrame).not.toContain('Write(ticketing.html)');
    expect(expandedFrame).toContain('Write(ticketing.html)');
    expect(expandedFrame).toContain(`${TOOL_RUNNING_GLYPH} Write(ticketing.html)`);
    expect(finishedFrame).toContain(`${TOOL_DONE_GLYPH} Write(ticketing.html)`);
    expect(expandedFrame).toContain('read_file(architecture.md)');
    expect(expandedFrame).toContain('Bash(bun run build)');
    expect(expandedFrame).toContain('app.publish@1');
    expect(transcript.join('')).toContain(`${TOOL_DONE_GLYPH} Write(ticketing.html)`);
    expect(expandedFrame).not.toContain('PRIVATE-document-body');
  } finally {
    process.stdout.write = output;
  }
});

test('NEXT-TUI-TOOL-LOG-NOT-PINNED: tool rows stay where they happened, between streamed text and above the final answer', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  // 출처: #47304 compact display hotfix uses the existing 80×18 screen fixture.
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 18, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: 'read then answer', ts: new Date().toISOString() });
  mockAssistantTextSource = true;
  mockDeltaText = '';
  let liveFrame = '';
  let resolveLivePaint: (() => void) | undefined;
  const livePaint = new Promise<void>((resolve) => { resolveLivePaint = resolve; });
  duringTurnHook = async (_signal, emit) => {
    emit?.('BEFORE-TOOL\n', false, 'assistant-text');
    toolActivityHandler?.({ phase: 'start', id: 'read-notes', name: 'Read', target: 'notes.txt' });
    toolActivityHandler?.({ phase: 'finish', id: 'read-notes', name: 'Read' });
    emit?.('AFTER-TOOL\n', false, 'assistant-text');
    // Keep the turn running until the real painter has drawn the post-tool delta.
    await livePaint;
    liveFrame = replayPaintWrites(transcript).at(-1) ?? '';
    appendMessage(session.id, { role: 'assistant', content: 'FINAL-ANSWER', replyFinal: true, ts: new Date().toISOString() });
  };
  // Expand the tool log through the same Ctrl+O input a person uses.
  keys.push({ name: 'o', ctrl: true, shift: false, raw: '\x0f' }, { name: 'enter', ctrl: false, shift: false, raw: '\r' });
  // Quit at the actual idle edge, after settlement has painted the canonical transcript.
  const priorLog = debug.log;
  debug.log = ((category: string, event: string, data?: unknown) => {
    if (category === 'turn-life' && event === 'turn-life:idle') {
      setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\x11' }), 0);
    }
    return priorLog.call(debug, category, event, data);
  }) as typeof debug.log;
  submittedInputs.push('read then answer');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    transcript.push(String(chunk));
    if (resolveLivePaint && replayPaintWrites(transcript).at(-1)?.includes('AFTER-TOOL')) {
      const resolve = resolveLivePaint;
      resolveLivePaint = undefined;
      resolve();
    }
    return true;
  }) as typeof process.stdout.write;
  const rowOf = (frame: string, needle: string) => frame.split('\n').findIndex((line) => line.includes(needle));
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off', compactHeight: 18 });
    // Live: text before the tool, the tool row, then text after it — one flow, not a tool block on top.
    const tool = rowOf(liveFrame, `${TOOL_DONE_GLYPH} Read(notes.txt)`);
    expect(liveFrame).toContain('BEFORE-TOOL');
    // NEXT-TUI-WORKING-ROW: while the turn runs, a progress row sits under the streamed text; once settled it is gone.
    expect(liveFrame).toMatch(/(?:Thinking|Responding|Working|Running \w+)[^\n]*\(\d+s • esc to interrupt\)/u);
    expect(rowOf(liveFrame, 'BEFORE-TOOL')).toBeLessThan(tool);
    expect(tool).toBeLessThan(rowOf(liveFrame, 'AFTER-TOOL'));
    // Settled: the row stays after its user message and above the saved answer, not pinned below it.
    const settled = replayPaintWrites(transcript).filter((frame) => frame.includes('FINAL-ANSWER')).at(-1) ?? '';
    const settledTool = rowOf(settled, `${TOOL_DONE_GLYPH} Read(notes.txt)`);
    expect(rowOf(settled, 'read then answer')).toBeLessThan(settledTool);
    expect(settled).not.toContain('esc to interrupt');
    expect(settledTool).toBeLessThan(rowOf(settled, 'FINAL-ANSWER'));
    // #37966: the turn-end «Worked for» marker stays below the answer, not displaced by the tool rows.
    expect(rowOf(settled, 'FINAL-ANSWER')).toBeLessThan(rowOf(settled, 'Worked for'));
    // One turn, one «Worked for» row: the footer must not repeat the transcript marker at the bottom.
    expect(settled.split('\n').filter((line) => line.includes('Worked for')).length).toBe(1);
  } finally {
    debug.log = priorLog;
    process.stdout.write = output;
  }
});

test.each([false, true])('continuation progress at turn open and tool start (expanded=%s)', async (expanded) => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  mockDeltaText = '';
  mockAssistantTextSource = true;
  // A pledge reply arms goal-continue; the follow-up is the internal turn that paints «↻ Continuing».
  mockLocalChatTurnResult = { goalComplete: false };
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  if (expanded) keys.push({ name: 'o', ctrl: true, shift: false, raw: '\x0f' });
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('open the door');
  const frames: string[] = [];
  const snap = (): void => { frames.push(replayPaintWrites(transcript).at(-1) ?? ''); };
  let sawInternal = false;
  duringTurnHook = async (_signal, emit) => {
    if (turnTextsSeen.at(-1) === 'open the door') {
      // The real chat child persists the submitted user message before its reply.
      appendMessage(session.id, { role: 'user', content: 'open the door', ts: new Date().toISOString() });
      appendMessage(session.id, { role: 'assistant', content: 'I will run the remaining checks now.', ts: new Date().toISOString() });
      return;
    }
    const last = turnTextsSeen.at(-1) ?? '';
    if (last.startsWith('[plan]')) {
      appendMessage(session.id, { role: 'assistant', content: 'I will run the remaining checks now.', ts: new Date().toISOString() });
      return;
    }
    if (!last.startsWith('[골 이어가기]')) return;
    if (sawInternal) return;
    sawInternal = true;
    // The banner is already up: the turn opened before this hook. A byte does not have to arrive first.
    snap();
    toolActivityHandler?.({ phase: 'start', id: 'after-open', name: 'Read', target: 'notes.txt' });
    snap();
    // Quit only after the banner frames. An earlier Ctrl+Q is an unread key and the door refuses the follow-up.
    setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\\x11' }), 80);
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  // A207 checks the banner at turn open, not pacing: the 45 s gap after the [plan] turn would outlast the 5 s test.
  const priorTrack = process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRACK;
  const pacingEnv = process.env.ELANOUS_TUI_TURN_PACING;
  process.env.ELANOUS_TUI_TURN_PACING = 'off';
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      expect(frame).toContain('↻ Continuing');
      if (!expanded) expect(frame).toContain('Working on');
    }
    expect(frames[0]).not.toContain('Read(notes.txt)');
    if (expanded) expect(frames[1]).toContain('Read(notes.txt)');
    else expect(frames[1]).not.toContain('Read(notes.txt)');
  } finally {
    process.stdout.write = output;
    if (priorTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = priorTrack;
    if (pacingEnv === undefined) delete process.env.ELANOUS_TUI_TURN_PACING; else process.env.ELANOUS_TUI_TURN_PACING = pacingEnv;
  }
});

test.each([false, true])('tool-only continuation progress before text (expanded=%s)', async (expanded) => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 100, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  mockDeltaText = '';
  mockLocalChatTurnResult = { goalComplete: false };
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  if (expanded) keys.push({ name: 'o', ctrl: true, shift: false, raw: '\x0f' });
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  submittedInputs.push('open the door');
  const frames: string[] = [];
  const snap = (): void => { frames.push(replayPaintWrites(transcript).at(-1) ?? ''); };
  let sawInternal = false;
  duringTurnHook = () => {
    if (turnTextsSeen.at(-1) === 'open the door') {
      // The real chat child persists the submitted user message before its reply.
      appendMessage(session.id, { role: 'user', content: 'open the door', ts: new Date().toISOString() });
      appendMessage(session.id, { role: 'assistant', content: 'I will run the remaining checks now.', ts: new Date().toISOString() });
      return;
    }
    const last = turnTextsSeen.at(-1) ?? '';
    if (last.startsWith('[plan]')) {
      appendMessage(session.id, { role: 'assistant', content: 'I will run the remaining checks now.', ts: new Date().toISOString() });
      return;
    }
    if (!last.startsWith('[골 이어가기]')) return;
    if (sawInternal) return;
    sawInternal = true;
    // The banner is already up before the tool. Starting the tool must still paint its own line.
    snap();
    toolActivityHandler?.({ phase: 'start', id: 'tool-only', name: 'Read', target: 'notes.txt' });
    snap();
    // Quit only after the banner frames. An earlier Ctrl+Q is an unread key and the door refuses the follow-up.
    setTimeout(() => enqueueReadKey({ name: 'q', ctrl: true, shift: false, raw: '\\x11' }), 80);
  };
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  // A207 checks the banner at turn open, not pacing: the 45 s gap after the [plan] turn would outlast the 5 s test.
  const priorTrack = process.env.ELANOUS_TRACK;
  delete process.env.ELANOUS_TRACK;
  const pacingEnv = process.env.ELANOUS_TUI_TURN_PACING;
  process.env.ELANOUS_TUI_TURN_PACING = 'off';
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(frames).toHaveLength(2);
    for (const frame of frames) {
      expect(frame).toContain('↻ Continuing');
      if (!expanded) expect(frame).toContain('Working on');
    }
    expect(frames[0]).not.toContain('Read(notes.txt)');
    if (expanded) expect(frames[1]).toContain('Read(notes.txt)');
    else expect(frames[1]).not.toContain('Read(notes.txt)');
    expect(frames[1]).not.toContain('now open');
  } finally {
    process.stdout.write = output;
    if (priorTrack === undefined) delete process.env.ELANOUS_TRACK; else process.env.ELANOUS_TRACK = priorTrack;
    if (pacingEnv === undefined) delete process.env.ELANOUS_TUI_TURN_PACING; else process.env.ELANOUS_TUI_TURN_PACING = pacingEnv;
  }
});

test('detail view retains a completed tool activity when no matching result was saved', async () => {
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
  Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
  const session = createSession({ source: 'tui' });
  setActiveSessionId(session.id);
  appendMessage(session.id, { role: 'user', content: 'check a missing tool result', ts: new Date().toISOString() });
  duringTurnHook = () => {
    toolActivityHandler?.({ phase: 'start', id: 'missing-result', name: 'Read', target: 'notes.txt' });
    toolActivityHandler?.({ phase: 'finish', id: 'missing-result', name: 'Read' });
  };
  keys.push({ name: 'enter', ctrl: false, shift: false, raw: '\r' });
  keysAfterTurn = [{ name: 'pageup', ctrl: false, shift: false, raw: '\x1b[5~' },
    { name: 'q', ctrl: true, shift: false, raw: '\x11' }];
  submittedInputs.push('check a missing tool result');
  const output = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
  try {
    await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off' });
    expect(replayPaintWrites(transcript).some((frame) => frame.includes('● log ')
      && frame.includes(`${TOOL_DONE_GLYPH} Read(notes.txt)`))).toBe(true);
  } finally {
    process.stdout.write = output;
  }
});

describe('ELN-SEAT-IDLE-QUEUE-STALL — idle ∧ queued drains through the real input loop', () => {
  let previousCwd: string;
  let previousEnv: Record<string, string | undefined>;
  beforeEach(() => {
    const root = isolatedTestStateRoot!;
    const seat = join(root, 'seats', 'SIM-TEST');
    const home = join(root, 'home');
    mkdirSync(seat, { recursive: true });
    mkdirSync(home, { recursive: true });
    const env: Record<string, string> = {
      HOME: home, ELANOUS_LLM_MODE: 'fake', ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_SEAT: 'SIM-TEST',
      ELANOUS_TEST_SEAT_ROOT: root, ELANOUS_STATE_DIR: seat, ELANOUS_CONFIG_DIR: seat,
      ELANOUS_STATE_DIR_SOURCE: 'test', ELANOUS_NEST_DEPTH: '0',
    };
    previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    previousCwd = process.cwd();
    Object.assign(process.env, env);
    process.chdir(seat);
    savedSeatCwd = previousCwd;
    leaveTestSeat = () => {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
  });
  let leaveTestSeat: () => void;
  let savedSeatCwd: string;
  afterEach(() => { process.chdir(savedSeatCwd); leaveTestSeat(); });
  const CTRL_Q: Key = { name: 'q', ctrl: true, shift: false, raw: '\x11' };
  const ENTER: Key = { name: 'enter', ctrl: false, shift: false, raw: '\r' };

  /** Runs showNextTui with queue events captured; ends the TUI once `turns` chat turns have run. */
  async function runLoop(turns: number, body: () => void, options: Parameters<typeof showNextTui>[0] = {}) {
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
    Object.defineProperty(process.stdout, 'columns', { value: 80, configurable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 24, configurable: true });
    const session = createSession({ source: 'tui' });
    setActiveSessionId(session.id);
    const queueEvents: string[] = [];
    const savedLog = debug.log;
    debug.log = ((category: string, event: string, data?: unknown, extra?: unknown) => {
      if (category === 'queue') queueEvents.push(event);
      return (savedLog as (...args: unknown[]) => void).call(debug, category, event, data, extra);
    }) as typeof debug.log;
    const output = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => { transcript.push(String(chunk)); return true; }) as typeof process.stdout.write;
    const outerHook = duringTurnHook;
    duringTurnHook = async (signal, emit, onUsage) => {
      await outerHook?.(signal, emit, onUsage);
      if (turnTextsSeen.length >= turns) keysAfterTurn = [CTRL_Q];
    };
    // Safety net: a stalled queue never opens the expected turns — close the TUI so the assertion (not a hang) reports it.
    const guard = setTimeout(() => enqueueReadKey(CTRL_Q), 25_000);
    try {
      body();
      await showNextTui({ resumeSessionId: session.id, sidetabMode: 'off', queueIdleStallMs: 50, ...options });
    } finally {
      clearTimeout(guard);
      debug.log = savedLog;
      process.stdout.write = output;
      // Leave the seat dir before the outer afterEach deletes isolatedTestStateRoot.
      process.chdir(savedSeatCwd);
      leaveTestSeat();
    }
    return { queueEvents };
  }

  test('a plan item saved before the restart opens its own turn with no key pressed (boot · existing state)', async () => {
    resetExternalEventOneWire();
    const root = isolatedTestStateRoot!;
    const home = join(root, 'home');
    mkdirSync(join(home, 'elanous-hq', 'seat-state', 'SIM-TEST'), { recursive: true });
    const seatCwd = join(root, 'seats', 'SIM-TEST');
    mkdirSync(seatCwd, { recursive: true });
    const planDir = join(elanousStateRoot(), 'seat-plans');
    mkdirSync(planDir, { recursive: true });
    writeFileSync(join(planDir, 'SIM-TEST.json'), JSON.stringify({ absorbedUpTo: 0, items: [{
      id: 'task-1', seq: 1, title: '재시작 전에 저장된 항목', priority: 'normal', deps: [], sourceRequestId: 'mail#41',
      sourceText: '재시작 전에 저장된 항목', status: 'active',
    }] }));
    const { queueEvents } = await runLoop(1, () => {}, { seatPlanBootForTest: { cwd: seatCwd, home } });
    expect(turnTextsSeen).toHaveLength(1);
    expect(turnTextsSeen[0]).toContain('[계획] 재시작 전에 저장된 항목');
    // Either the boot kick reached the loop, or (this test terminal refuses a key nobody reads yet) it was refused,
    // said so, and the watchdog woke the loop one window later.
    expect(queueEvents.includes('boot-wake')
      || (queueEvents.includes('boot-wake-refused') && queueEvents.includes('idle-stall-wake'))).toBe(true);
  }, 30_000);

  test('a refused notice (already in the event ledger) does not strand the item behind it', async () => {
    resetExternalEventOneWire();
    // The first notice this queue makes is q1 — the ledger already holds q1, so its dispatch is refused as a duplicate.
    noteExternalEventOne({ id: 'q1', text: '이미 받은 알림', source: 'harness-child' });
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    duringTurnHook = () => {
      if (turnTextsSeen.length !== 1) return;
      for (const label of ['거부될-자식', '뒤에-선-자식']) {
        globalTaskNotificationQueue.enqueue({ taskId: `qstall-${label}`, agentName: 'worker', label, state: 'done', output: 'ok', truncated: false, durationMs: 1, finishedAt: 1_700_000_000_000 });
      }
      offset = 120_001;
    };
    try {
      keys.push(ENTER);
      submittedInputs.push('first typed turn');
      const { queueEvents } = await runLoop(2, () => {});
      expect(turnTextsSeen).toHaveLength(2);
      expect(turnTextsSeen[0]).toBe('first typed turn');
      expect(turnTextsSeen[1]).toContain('뒤에-선-자식');
      expect(turnTextsSeen.join('\n')).not.toContain('거부될-자식');
      // The duplicate never ran (above) and the item behind it was delivered. Which knock delivers it is not the point:
      // since the one door is always on (R1), its turn-end knock usually beats the 5 s idle watchdog.
      expect(queueEvents).toContain('delivered');
    } finally {
      clock.mockRestore();
      globalTaskNotificationQueue.clear();
      resetExternalEventOneWire();
    }
  }, 30_000);

  test('consecutive refused notices do not strand the remaining bundled notice', async () => {
    resetExternalEventOneWire();
    noteExternalEventOne({ id: 'q1', text: 'first duplicate', source: 'harness-child' });
    noteExternalEventOne({ id: 'q2', text: 'second duplicate', source: 'harness-child' });
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    duringTurnHook = () => {
      if (turnTextsSeen.length !== 1) return;
      for (const label of ['first duplicate', 'second duplicate', 'remaining notice']) {
        globalTaskNotificationQueue.enqueue({ taskId: `qstall-${label}`, agentName: 'worker', label, state: 'done', output: 'ok', truncated: false, durationMs: 1, finishedAt: 1_700_000_000_000 });
      }
      offset = 120_001; // not-policy: advance beyond the queue's quiet window in this fixture.
    };
    try {
      keys.push(ENTER);
      submittedInputs.push('first typed turn');
      await runLoop(2, () => {});
      expect(turnTextsSeen).toHaveLength(2);
      expect(turnTextsSeen[1]).toContain('remaining notice');
      expect(turnTextsSeen[1]).not.toContain('first duplicate');
      expect(turnTextsSeen[1]).not.toContain('second duplicate');
    } finally {
      clock.mockRestore();
      globalTaskNotificationQueue.clear();
      resetExternalEventOneWire();
    }
  }, 30_000);

  test('two notices landing at the same instant just before the turn ends both open, in order', async () => {
    resetExternalEventOneWire();
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    duringTurnHook = () => {
      if (turnTextsSeen.length === 1) {
        for (const label of ['동시-첫째', '동시-둘째']) {
          globalTaskNotificationQueue.enqueue({ taskId: `qstall-${label}`, agentName: 'worker', label, state: 'done', output: 'ok', truncated: false, durationMs: 1, finishedAt: 1_700_000_000_000 });
        }
      }
      offset += 120_001;
    };
    try {
      keys.push(ENTER);
      submittedInputs.push('typed turn before two notices');
      // Passive child results now ripen together into one ordered notice bundle.
      await runLoop(2, () => {});
      expect(turnTextsSeen).toHaveLength(2);
      const bundle = turnTextsSeen[1]!;
      expect(bundle.split('동시-첫째')).toHaveLength(2);
      expect(bundle.split('동시-둘째')).toHaveLength(2);
      expect(bundle).toContain('동시-첫째');
      expect(bundle).toContain('동시-둘째');
      expect(bundle.indexOf('동시-첫째')).toBeLessThan(bundle.indexOf('동시-둘째'));
    } finally {
      clock.mockRestore();
      globalTaskNotificationQueue.clear();
      resetExternalEventOneWire();
    }
  }, 30_000);

  test('a failed turn still lets the notice that arrived during it open next', async () => {
    resetExternalEventOneWire();
    mockLocalChatTurnError = 'provider refused the request';
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    duringTurnHook = () => {
      if (turnTextsSeen.length !== 1) return;
      globalTaskNotificationQueue.enqueue({ taskId: 'qstall-after-failure', agentName: 'worker', label: '실패-뒤-알림', state: 'done', output: 'ok', truncated: false, durationMs: 1, finishedAt: 1_700_000_000_000 });
      offset = 120_001;
    };
    try {
      keys.push(ENTER);
      submittedInputs.push('this turn fails');
      await runLoop(2, () => {});
      expect(handPullProbes).toEqual([['work', 'next', '--help']]);
      expect(turnTextsSeen).toHaveLength(2);
      expect(turnTextsSeen[1]).toContain('실패-뒤-알림');
    } finally {
      clock.mockRestore();
      globalTaskNotificationQueue.clear();
      resetExternalEventOneWire();
    }
  }, 30_000);
});
