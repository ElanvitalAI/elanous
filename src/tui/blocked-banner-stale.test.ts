// ELN-BLOCKED-BANNER-STALE (16:47 OP incident: «⏸ Blocked … a person is needed» remained on screen after
// RunShell re-verification succeeded) — synthetic universe tests driving real goal-continue, real notice-gate,
// real Next TUI frame renderer, real agent-event bridge, real els core sidebar/board, and real paneStatus.
import { describe, expect, test } from 'bun:test';
import type { AgentEventFrame } from '../agent-events/protocol.js';
import { parseUpdatePlanArgs } from '../code-edit/plan-tool.js';
import { parsePlanWire, planWireFromState, type PlanWire } from '../code-edit/plan-wire.js';
import { parsePaneRows } from '../els/attach-view.js';
import { createElsCore, type ElsPty } from '../els/core.js';
import { paneStatus } from '../els/pane-status.js';
import { statusBoardLines } from '../els/seat-status.js';
import { emptyJournal } from '../els/space.js';
import { layoutSpaceList, withCommands } from '../els/space-tabs-view.js';
import type { SerializedMessage } from '../session/index.js';
import { createAgentEventBridge, type AgentEventSink } from './agent-event-bridge.js';
import { createNoticeGate, nextNoticeRows } from './chat/notice-gate.js';
import { renderNextTuiLogFrame } from './core/render.js';
import { createGoalContinue, type ProgressRow } from './input/goal-continue.js';
import type { StartTurnIfIdleResult } from './input/internal-turn.js';

const SCREEN_COLS = 110; // Source: src/ux-sim/sim-world/daily-regression/dr19-goal-continue-vanish.ts
const SCREEN_ROWS = 28; // Source: src/ux-sim/sim-world/daily-regression/dr19-goal-continue-vanish.ts
const STALE_OUTPUT_OFFSET_MS = 40_000; // Source: src/tui/need-human-chain.test.ts
const FIXED_CLOCK_MS = 1_700_000_000_000; // Source: src/tui/need-human-chain.test.ts

const stripAnsi = (line: string): string => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function makePlanWire(steps: Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' | 'blocked'; reason?: string; code?: string }>): PlanWire {
  const parsed = parseUpdatePlanArgs({ plan: steps });
  if (!parsed.ok) throw new Error(parsed.reason);
  const wire = planWireFromState({ steps: parsed.args.plan, updatedAt: 1, version: 2 }, 1);
  const parsedWire = parsePlanWire(JSON.parse(JSON.stringify(wire)));
  if (!parsedWire) throw new Error('expected valid plan wire');
  return parsedWire;
}

interface SynthLogEntry {
  readonly category: string;
  readonly event: string;
  readonly data: Record<string, unknown>;
}

/** Synthetic TUI + els supervisor universe wired identically to src/tui/entry.ts. */
function createBlockedBannerUniverse(opts: { readonly simulateStaleBug?: boolean } = {}) {
  const synthLog: SynthLogEntry[] = [];
  const gate = createNoticeGate((kind, line) => {
    synthLog.push({ category: 'tui.notice', event: 'suppressed', data: { kind, line } });
  });
  let notices: string[] = [];
  const messages: SerializedMessage[] = [
    { role: 'user', content: 'Check deployment host via RunShell', ts: '2026-12-01T07:45:00.000Z' },
  ];

  let journal = emptyJournal();
  let lastRenderedScreen = '';
  const core = createElsCore({
    load: () => journal,
    save: (next) => { journal = next; },
    now: () => FIXED_CLOCK_MS,
    spawn: () => ({
      id: 'pty-op',
      isAlive: () => true,
      write: () => {},
      renderScreen: async () => lastRenderedScreen,
      onExit: () => {},
      kill: () => {},
      lastOutputAt: () => FIXED_CLOCK_MS - STALE_OUTPUT_OFFSET_MS,
    }) as ElsPty,
    mailBadges: () => new Map(),
  });
  core.start();
  const pane = (JSON.parse(core.newPane({ ws: 'HQ', cwd: '/tmp', command: ['sh'], title: 'OP' }).message) as { pane: string }).pane;
  core.setForegrounds(new Map([[pane, { kind: 'eln' as const, pid: 1, command: ['eln'] }]]));

  let seq = 0;
  const send = (event: AgentEventFrame['event']) => {
    core.agentEvent(pane, { op: 'event', v: 1, ws: 'HQ', pane, sid: 's-op', seq: ++seq, at: FIXED_CLOCK_MS, event });
  };
  const sink: AgentEventSink = {
    state: (state) => send({ kind: 'state', state }),
    turn: (phase, id) => send({ kind: 'turn', phase, id }),
    notice: () => {},
    seatState: (input) => send({
      kind: 'state',
      state: input.state === 'BLOCKED' ? 'blocked' : 'idle',
      code: input.state,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(input.detail ? { detail: input.detail } : {}),
    }),
  };
  const bridge = createAgentEventBridge(sink, () => `turn-${seq + 1}`);

  const pushNotice = (line: string) => {
    notices = nextNoticeRows(notices, { kind: 'notice', line }, gate);
  };
  const clearBlocked = (causeKey?: string, bannerLine?: string): boolean => {
    if (opts.simulateStaleBug) return false;
    const next = nextNoticeRows(
      notices,
      { kind: 'unblocked', ...(causeKey ? { causeKey } : {}), ...(bannerLine ? { bannerLine } : {}) },
      gate,
    );
    if (next.length === notices.length && next.every((row, i) => row === notices[i])) return false;
    notices = next;
    return true;
  };

  const gc = createGoalContinue({
    startTurnIfIdle: () => ({ opened: true, turnId: 'auto-1' }) as StartTurnIfIdleResult,
    isEnabled: () => true,
    notify: (line) => pushNotice(line),
    onBlocked: (reason, detail) => { bridge.blocked(reason, detail); },
    onUnblocked: (info) => {
      bridge.resume();
      const bannerRemoved = clearBlocked(info?.causeKey, info?.bannerLine);
      synthLog.push({
        category: 'tui.blocked-banner',
        event: 'unblocked-applied',
        data: {
          causeKey: info?.causeKey ?? null,
          resolution: info?.resolution ?? null,
          resolvedTools: info?.resolvedTools ?? [],
          bannerRemoved,
        },
      });
    },
    log: (category, event, data) => { synthLog.push({ category, event, data }); },
    seat: 'OP',
  });

  const renderScreen = (): string => {
    const frame = renderNextTuiLogFrame({
      messages,
      columns: SCREEN_COLS,
      rows: SCREEN_ROWS,
      header: ['elanous · OP'],
      footer: ['Enter send · Ctrl+Q quit'],
      promptLine: '❯ ',
      notices,
      activity: [],
      scroll: 0,
      expandedToolIndexes: new Set<number>(),
    });
    lastRenderedScreen = frame.body.map(stripAnsi).join('\n');
    return lastRenderedScreen;
  };

  const runInternalTurn = (input: {
    readonly reply: string;
    readonly failed?: boolean;
    readonly plan?: PlanWire;
    readonly rows?: ReadonlyArray<ProgressRow>;
  }): { readonly screen: string; readonly paneState: string; readonly sidebar: string; readonly board: string } => {
    bridge.busy(true);
    messages.push({ role: 'assistant', content: input.reply, ts: '2026-12-01T07:47:00.000Z' });
    gc.noteTurnEnded({
      lines: input.reply.split('\n'),
      ...(input.failed !== undefined ? { failed: input.failed } : {}),
      ...(input.plan ? { plan: input.plan } : {}),
      ...(input.rows ? { rows: input.rows } : {}),
    });
    bridge.busy(false);
    const screen = renderScreen();
    const listJson = core.list().message;
    const sidebar = layoutSpaceList(withCommands(parsePaneRows(listJson), listJson), pane, 40, 24).lines.join('\n'); // Source: src/tui/need-human-chain.test.ts
    const board = statusBoardLines((JSON.parse(listJson) as { panes: never[] }).panes, FIXED_CLOCK_MS).join('\n');
    const derived = paneStatus({
      pane,
      alive: true,
      exited: false,
      screen: `${screen}\n❯ `,
      lastOutputAt: FIXED_CLOCK_MS - STALE_OUTPUT_OFFSET_MS,
      now: FIXED_CLOCK_MS,
    });
    return { screen, paneState: derived.state, sidebar, board };
  };

  return {
    gc,
    bridge,
    synthLog,
    pushNotice,
    getNotices: () => [...notices],
    renderScreen,
    runInternalTurn,
  };
}

/** Fail-closed oracle: after cause resolution + next successful turn, any leftover Blocked banner MUST fail. */
function verifyBlockedBannerClearedOracle(screen: string, synthLog: readonly SynthLogEntry[]): { readonly ok: boolean; readonly reason?: string } {
  const hasStaleBanner = /⏸\s*Blocked:/u.test(screen) || /\ba person is needed\b/iu.test(screen);
  if (hasStaleBanner) return { ok: false, reason: 'stale-blocked-banner-remained' };
  const cleared = synthLog.find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'cleared');
  if (!cleared || cleared.data.turnSucceeded !== true || cleared.data.bannerRemoved !== true) {
    return { ok: false, reason: 'missing-cleared-observation' };
  }
  const applied = synthLog.find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'unblocked-applied');
  if (!applied || applied.data.bannerRemoved !== true) {
    return { ok: false, reason: 'banner-removal-not-observed' };
  }
  return { ok: true };
}

describe('blocked_banner_stale (ELN-BLOCKED-BANNER-STALE)', () => {
  test('blocked_banner_stale: RunShell cause resolved + next successful turn clears TUI Blocked banner and els supervisor state', () => {
    const u = createBlockedBannerUniverse();

    // 1. Blocked banner raised for RunShell failure (16:47 OP incident).
    const t1 = u.runInternalTurn({
      reply: 'RunShell verification failed on host check.',
      plan: makePlanWire([
        { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
      ]),
    });
    expect(t1.screen).toContain('⏸ Blocked: RunShell 재검증 실패: exit 1 — a person is needed');
    expect(t1.paneState).toBe('blocked');
    expect(t1.sidebar).toContain('⚪✋ OP');
    expect(t1.board).toMatch(/OP\s+BLOCKED\s+HUMAN_DECISION/);

    // 2. Cause resolved + next successful internal turn (RunShell succeeds, no update_plan wire).
    const t2 = u.runInternalTurn({
      reply: 'RunShell 재검증 성공 (exit 0). 정상 복구 확인.',
      rows: [
        { role: 'tool', toolName: 'RunShell', toolArgs: { command: 'check-health' }, toolResult: { exitCode: 0, ok: true, output: 'healthy' } },
      ],
    });
    expect(t2.screen).not.toContain('⏸ Blocked');
    expect(t2.screen).not.toContain('a person is needed');
    expect(t2.paneState).not.toBe('blocked');
    expect(t2.sidebar).not.toContain('✋');
    expect(t2.board).toMatch(/OP\s+IDLE/);

    // 3. Synthetic execution log jointly observes cause resolution + turn success + banner removal.
    const cleared = u.synthLog.find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'cleared');
    expect(cleared).toBeDefined();
    expect(cleared?.data).toMatchObject({
      causeKey: 'tools:shell',
      resolution: 'same-cause-reverify-succeeded',
      resolvedTools: ['shell'],
      turnSucceeded: true,
      bannerRemoved: true,
    });
    expect(verifyBlockedBannerClearedOracle(t2.screen, u.synthLog)).toEqual({ ok: true });
  });

  test('blocked_banner_stale failure path 1: injected RunShell re-verification failure is never misrecorded as a successful turn and keeps banner', () => {
    const u = createBlockedBannerUniverse();

    u.runInternalTurn({
      reply: 'RunShell failed.',
      plan: makePlanWire([
        { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
      ]),
    });

    // Inject failing RunShell re-verification (even with optimistic plan status 'completed').
    const failedReverify = u.runInternalTurn({
      reply: 'Retried RunShell check.',
      plan: makePlanWire([{ step: 'verify host via RunShell', status: 'completed' }]),
      rows: [
        { role: 'tool', toolName: 'RunShell', toolArgs: { command: 'check-health' }, toolResult: { exitCode: 1, ok: false, error: 'connection refused' } },
      ],
    });
    expect(failedReverify.screen).toContain('⏸ Blocked: RunShell 재검증 실패: exit 1 — a person is needed');
    expect(failedReverify.paneState).toBe('blocked');
    expect(failedReverify.sidebar).toContain('⚪✋ OP');
    expect(u.synthLog.some((e) => e.category === 'tui.blocked-banner' && e.event === 'cleared')).toBe(false);
    const reverifyFailed = u.synthLog.find((e) => e.category === 'tui.blocked-banner' && e.event === 'reverify-failed');
    expect(reverifyFailed?.data).toMatchObject({
      causeKey: 'tools:shell',
      reason: 'cause-reverify-failed',
      failedGroups: ['shell'],
      turnSucceeded: false,
      bannerKept: true,
    });

    // Inject failed turn itself (failed: true) -> still never recorded as success, banner stays.
    const crashedTurn = u.runInternalTurn({
      reply: '',
      failed: true,
    });
    expect(crashedTurn.screen).toContain('⏸ Blocked: RunShell 재검증 실패: exit 1 — a person is needed');
    expect(u.synthLog.some((e) => e.category === 'tui.blocked-banner' && e.event === 'cleared')).toBe(false);
    expect(u.synthLog.filter((e) => e.category === 'tui.blocked-banner' && e.event === 'reverify-failed').length).toBe(2);
  });

  test('blocked_banner_stale failure path 2: fail-closed oracle rejects leftover Blocked banner after cause resolution + successful turn', () => {
    const buggy = createBlockedBannerUniverse({ simulateStaleBug: true });
    buggy.runInternalTurn({
      reply: 'RunShell failed.',
      plan: makePlanWire([
        { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
      ]),
    });
    const afterSuccess = buggy.runInternalTurn({
      reply: 'RunShell 재검증 성공.',
      rows: [
        { role: 'tool', toolName: 'Bash', toolArgs: { command: 'true' }, toolResult: { exitCode: 0, ok: true } },
      ],
    });
    expect(afterSuccess.screen).toContain('⏸ Blocked: RunShell 재검증 실패: exit 1 — a person is needed');
    expect(verifyBlockedBannerClearedOracle(afterSuccess.screen, buggy.synthLog)).toEqual({
      ok: false,
      reason: 'stale-blocked-banner-remained',
    });
  });

  test('blocked_banner_stale: unrelated mail wake does not clear an unverified human-decision block; explicit plan completion does', () => {
    const u = createBlockedBannerUniverse();
    u.runInternalTurn({
      reply: 'Waiting for owner approval.',
      plan: makePlanWire([
        { step: 'approve rollout', status: 'blocked', reason: 'owner approval needed' },
      ]),
    });

    // Unrelated passive read tool turn with no plan update must keep the human-decision block (SIDETAB-TWO-MARKS).
    const passiveWake = u.runInternalTurn({
      reply: 'Checked inbox.',
      rows: [{ role: 'tool', toolName: 'MsgList', toolResult: { ok: true, count: 0 } }],
    });
    expect(passiveWake.screen).toContain('⏸ Blocked: owner approval needed — a person is needed');
    expect(passiveWake.sidebar).toContain('⚪✋ OP');

    // Explicit plan completion clears the banner and unblocks els.
    const resolved = u.runInternalTurn({
      reply: 'Owner approved and rollout finished.',
      plan: makePlanWire([{ step: 'approve rollout', status: 'completed' }]),
    });
    expect(resolved.screen).not.toContain('⏸ Blocked');
    expect(resolved.screen).not.toContain('a person is needed');
    expect(resolved.sidebar).not.toContain('✋');
    expect(verifyBlockedBannerClearedOracle(resolved.screen, u.synthLog)).toEqual({ ok: true });
  });

  test('blocked_banner_stale edge (FU): resolving RunShell removes only the matching-cause banner and keeps separate-cause Blocked banner + non-blocked notices', () => {
    const u = createBlockedBannerUniverse();
    u.pushNotice('⟳ 재기동 필요 (새 판 deadbeef1234)');
    u.pushNotice('⏸ Blocked: owner approval needed — a person is needed · any key resumes');
    u.runInternalTurn({
      reply: 'RunShell failed.',
      plan: makePlanWire([
        { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
      ]),
    });
    expect(u.getNotices()).toEqual([
      '⟳ 재기동 필요 (새 판 deadbeef1234)',
      '⏸ Blocked: owner approval needed — a person is needed · any key resumes',
      '⏸ Blocked: RunShell 재검증 실패: exit 1 — a person is needed · any key resumes',
    ]);

    const afterShellOk = u.runInternalTurn({
      reply: 'RunShell re-verification passed.',
      rows: [{ role: 'tool', toolName: 'RunShell', toolArgs: { command: 'true' }, toolResult: { exitCode: 0, ok: true } }],
    });
    expect(afterShellOk.screen).not.toContain('RunShell 재검증 실패');
    expect(afterShellOk.screen).toContain('⏸ Blocked: owner approval needed — a person is needed');
    expect(afterShellOk.screen).toContain('⟳ 재기동 필요 (새 판 deadbeef1234)');
  });
});
