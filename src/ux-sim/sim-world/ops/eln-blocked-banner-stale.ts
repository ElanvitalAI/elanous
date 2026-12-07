// ELN-BLOCKED-BANNER-STALE — stale blocked banner clears on the next successful turn after its cause resolves.
// Evidence scene for the 16:47 OP incident: «⏸ Blocked … a person is needed» stayed on the eln TUI screen after the
// RunShell re-verification had already succeeded, so people misread a resolved stop as still blocked.
// run(ctx) drives the REAL code path — createGoalContinue (src/tui/input/goal-continue.ts) ⊕ notice-gate
// (src/tui/chat/notice-gate.ts) ⊕ Next TUI frame renderer (src/tui/core/render.ts) ⊕ agent-event bridge
// (src/tui/agent-event-bridge.ts) ⊕ els core sidebar/board (src/els/*) ⊕ paneStatus — against fake devices inside
// ctx.universeRoot, and checks every done-when line against independent literals (내부 문서 `SIMKIT` §1 §4):
//   · 판정식 — same-cause resolution + next successful turn ⇒ the old Blocked line is gone from the rendered screen.
//   · 필수 — the synthetic execution record keeps cause resolution · next turn success · banner removal together.
//   · 엣지(FU) — a separate-cause Blocked banner and plain notices survive the clearing turn.
//   · 실패 경로 — a failed cause revalidation is never recorded as a successful turn; a leftover banner fails the oracle.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentEventFrame } from '../../../agent-events/protocol.js';
import { parseUpdatePlanArgs } from '../../../code-edit/plan-tool.js';
import { parsePlanWire, planWireFromState, type PlanWire } from '../../../code-edit/plan-wire.js';
import { parsePaneRows } from '../../../els/attach-view.js';
import { createElsCore, type ElsPty } from '../../../els/core.js';
import { paneStatus } from '../../../els/pane-status.js';
import { statusBoardLines } from '../../../els/seat-status.js';
import { emptyJournal } from '../../../els/space.js';
import { layoutSpaceList, withCommands } from '../../../els/space-tabs-view.js';
import type { SerializedMessage } from '../../../session/index.js';
import { createAgentEventBridge, type AgentEventSink } from '../../../tui/agent-event-bridge.js';
import { createNoticeGate, nextNoticeRows } from '../../../tui/chat/notice-gate.js';
import { renderNextTuiLogFrame } from '../../../tui/core/render.js';
import { createGoalContinue, type ProgressRow } from '../../../tui/input/goal-continue.js';
import type { StartTurnIfIdleResult } from '../../../tui/input/internal-turn.js';
import type { SimWorldScenario } from '../types.js';

const SCREEN_COLS = 110; // Source: src/ux-sim/sim-world/daily-regression/dr19-goal-continue-vanish.ts
const SCREEN_ROWS = 28; // Source: src/ux-sim/sim-world/daily-regression/dr19-goal-continue-vanish.ts
const STALE_OUTPUT_OFFSET_MS = 40_000; // not-policy: scenario clock offset — 40s before the frozen now (mirrors src/tui/need-human-chain.test.ts), not a runtime knob
const FIXED_CLOCK_MS = Date.parse('2023-11-14T22:13:20.000Z'); // Source: src/tui/need-human-chain.test.ts (1_700_000_000_000)

const RUNSHELL_BANNER_SHOWN = '⏸ Blocked: RunShell 재검증 실패: exit 1 — a person is needed';
const RUNSHELL_BANNER = `${RUNSHELL_BANNER_SHOWN} · any key resumes`;
const OWNER_BANNER = '⏸ Blocked: owner approval needed — a person is needed · any key resumes';
const RESTART_NOTICE = '⟳ 재기동 필요 (새 판 deadbeef1234)';

const stripAnsi = (line: string): string => line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

interface SynthLogEntry {
  readonly category: string;
  readonly event: string;
  readonly data: Record<string, unknown>;
}

function makePlanWire(
  steps: Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' | 'blocked'; reason?: string }>,
): PlanWire {
  const parsed = parseUpdatePlanArgs({ plan: steps });
  if (!parsed.ok) throw new Error(parsed.reason);
  const wire = planWireFromState({ steps: parsed.args.plan, updatedAt: 1, version: 2 }, 1);
  const parsedWire = parsePlanWire(JSON.parse(JSON.stringify(wire)));
  if (!parsedWire) throw new Error('expected valid plan wire');
  return parsedWire;
}

/** Synthetic TUI + els supervisor universe wired identically to src/tui/entry.ts (fake PTY, fixed clock, no I/O). */
function createBlockedBannerUniverse(opts: { readonly seatCwd: string; readonly simulateStaleBug?: boolean }) {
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
  const pane = (JSON.parse(core.newPane({ ws: 'HQ', cwd: opts.seatCwd, command: ['sh'], title: 'OP' }).message) as { pane: string }).pane;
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

  const pushNotice = (line: string): void => {
    notices = nextNoticeRows(notices, { kind: 'notice', line }, gate);
  };
  const clearBlocked = (causeKey?: string, bannerLine?: string): boolean => {
    if (opts.simulateStaleBug) return false;
    const next = nextNoticeRows(
      notices,
      { kind: 'unblocked', ...(causeKey ? { causeKey } : {}), ...(bannerLine ? { bannerLine } : {}) },
      gate,
    );
    if (next.length === notices.length && next.every((row, index) => row === notices[index])) return false;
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
      return bannerRemoved;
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
    const sidebar = layoutSpaceList(withCommands(parsePaneRows(listJson), listJson), pane, 40, 24).lines.join('\n');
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

  return { synthLog, pushNotice, getNotices: () => [...notices], runInternalTurn };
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'ELN-BLOCKED-BANNER-STALE',
    title: 'stale blocked banner clears on next successful turn after its cause resolves',
    async run(ctx) {
      const mismatches: Array<{ step: string; expected: string; observed: string }> = [];
      const summarize = (text: string): string => JSON.stringify(text.length > 160 ? `${text.slice(0, 160)}…` : text);
      const must = (step: string, pass: boolean, expected: string, observed: string): void => {
        ctx.recorder.event('blocked-banner-stale.check', { step, pass, expected, observed });
        if (!pass) mismatches.push({ step, expected, observed });
      };

      const recordDir = join(ctx.universeRoot, 'blocked-banner-stale');
      mkdirSync(recordDir, { recursive: true });
      const writeSynthRecord = (name: string, entries: readonly SynthLogEntry[]): string => {
        const path = join(recordDir, name);
        writeFileSync(path, `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`);
        return path;
      };
      const readJsonlRows = (path: string): readonly SynthLogEntry[] =>
        readFileSync(path, 'utf8').split('\n').filter((line) => line.trim().length > 0)
          .map((line) => JSON.parse(line) as SynthLogEntry);

      // 판정식 — raise the needs-person Blocked banner for the RunShell cause, resolve the same cause,
      // inject the next successful turn, and the old Blocked line must be gone from the rendered screen.
      const judgment = createBlockedBannerUniverse({ seatCwd: join(ctx.universeRoot, 'seat-op') });
      const raised = judgment.runInternalTurn({
        reply: 'RunShell verification failed on host check.',
        plan: makePlanWire([
          { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
        ]),
      });
      must('judgment/raised/banner', raised.screen.includes(RUNSHELL_BANNER_SHOWN), `screen contains ${RUNSHELL_BANNER_SHOWN}`, summarize(raised.screen));
      must('judgment/raised/pane-state', raised.paneState === 'blocked', 'paneState blocked (a person is needed)', raised.paneState);
      must('judgment/raised/sidebar', raised.sidebar.includes('⚪✋ OP'), 'sidebar contains ⚪✋ OP', summarize(raised.sidebar));
      must('judgment/raised/board', /OP\s+BLOCKED\s+HUMAN_DECISION/.test(raised.board), 'board matches /OP\\s+BLOCKED\\s+HUMAN_DECISION/', summarize(raised.board));

      const resolved = judgment.runInternalTurn({
        reply: 'RunShell 재검증 성공 (exit 0). 정상 복구 확인.',
        rows: [
          { role: 'tool', toolName: 'RunShell', toolArgs: { command: 'check-health' }, toolResult: { exitCode: 0, ok: true, output: 'healthy' } },
        ],
      });
      must('judgment/resolved/no-blocked-line', !resolved.screen.includes('⏸ Blocked'), 'screen free of ⏸ Blocked', summarize(resolved.screen));
      must('judgment/resolved/no-person-needed', !resolved.screen.includes('a person is needed'), 'screen free of a person is needed', summarize(resolved.screen));
      must('judgment/resolved/pane-state', resolved.paneState !== 'blocked', 'paneState not blocked', resolved.paneState);
      must('judgment/resolved/sidebar', !resolved.sidebar.includes('✋'), 'sidebar free of ✋', summarize(resolved.sidebar));
      must('judgment/resolved/board', /OP\s+IDLE/.test(resolved.board), 'board matches /OP\\s+IDLE/', summarize(resolved.board));

      const cleared = judgment.synthLog.find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'cleared');
      must(
        'judgment/record/cleared',
        cleared?.data.causeKey === 'tools:shell'
          && cleared?.data.resolution === 'same-cause-reverify-succeeded'
          && JSON.stringify(cleared?.data.resolvedTools) === JSON.stringify(['shell'])
          && cleared?.data.turnSucceeded === true
          && cleared?.data.bannerRemoved === true,
        'cleared record: causeKey tools:shell · resolution same-cause-reverify-succeeded · resolvedTools ["shell"] · turnSucceeded true · bannerRemoved true',
        JSON.stringify(cleared?.data ?? null),
      );
      const applied = judgment.synthLog.find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'unblocked-applied');
      must('judgment/record/unblocked-applied', applied?.data.bannerRemoved === true, 'unblocked-applied record: bannerRemoved true', JSON.stringify(applied?.data ?? null));
      const oracleGreen = verifyBlockedBannerClearedOracle(resolved.screen, judgment.synthLog);
      must('judgment/oracle', oracleGreen.ok === true && oracleGreen.reason === undefined, 'oracle { ok: true }', JSON.stringify(oracleGreen));

      // 합성 실행 기록 — the synthetic execution record keeps cause resolution · next turn success · banner removal
      // together (written under ctx.universeRoot, then read back and re-checked against the same literals).
      const judgmentLogPath = writeSynthRecord('synth-log.jsonl', judgment.synthLog);
      const readCleared = readJsonlRows(judgmentLogPath).find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'cleared');
      must(
        'judgment/record-file/joint-observation',
        readCleared?.data.causeKey === 'tools:shell'
          && readCleared?.data.resolution === 'same-cause-reverify-succeeded'
          && readCleared?.data.turnSucceeded === true
          && readCleared?.data.bannerRemoved === true,
        'synth-log.jsonl cleared row: causeKey tools:shell · resolution same-cause-reverify-succeeded · turnSucceeded true · bannerRemoved true',
        JSON.stringify(readCleared?.data ?? null),
      );
      const recordMd = [
        '# ELN-BLOCKED-BANNER-STALE — synthetic execution record',
        `- raised: ${RUNSHELL_BANNER}`,
        `- cause resolved: ${String(cleared?.data.resolution ?? 'none')} (${String(cleared?.data.causeKey ?? 'none')})`,
        `- next turn: ${cleared?.data.turnSucceeded === true ? 'successful (turnSucceeded=true)' : 'not successful'}`,
        `- banner removed: ${cleared?.data.bannerRemoved === true ? 'bannerRemoved=true' : 'bannerRemoved=false'}`,
        `- unrelated cause kept: ${OWNER_BANNER}`,
        '- failed reverify: turnSucceeded=false (never a successful turn)',
        '',
      ].join('\n');
      const recordMdPath = join(recordDir, 'record.md');
      writeFileSync(recordMdPath, recordMd);
      const mdBack = readFileSync(recordMdPath, 'utf8');
      must(
        'judgment/record-file/md-marks',
        mdBack.includes('cause resolved: same-cause-reverify-succeeded (tools:shell)')
          && mdBack.includes('next turn: successful (turnSucceeded=true)')
          && mdBack.includes('banner removed: bannerRemoved=true')
          && mdBack.includes(`unrelated cause kept: ${OWNER_BANNER}`)
          && mdBack.includes('failed reverify: turnSucceeded=false (never a successful turn)'),
        'record.md marks: cause resolved · next turn success · banner removal · unrelated kept · failed reverify not success',
        mdBack.replace(/\n/g, ' | '),
      );

      // 엣지(FU) — resolving the RunShell cause clears only its own banner; a separate-cause Blocked banner
      // and an ordinary notice survive the same clearing turn untouched.
      const edge = createBlockedBannerUniverse({ seatCwd: join(ctx.universeRoot, 'seat-op-edge') });
      edge.pushNotice(RESTART_NOTICE);
      edge.pushNotice(OWNER_BANNER);
      edge.runInternalTurn({
        reply: 'RunShell failed.',
        plan: makePlanWire([
          { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
        ]),
      });
      must(
        'edge/raised/notices',
        JSON.stringify(edge.getNotices()) === JSON.stringify([RESTART_NOTICE, OWNER_BANNER, RUNSHELL_BANNER]),
        `notices exactly: [${RESTART_NOTICE}, ${OWNER_BANNER}, ${RUNSHELL_BANNER}]`,
        JSON.stringify(edge.getNotices()),
      );
      const edgeAfter = edge.runInternalTurn({
        reply: 'RunShell re-verification passed.',
        rows: [{ role: 'tool', toolName: 'RunShell', toolArgs: { command: 'true' }, toolResult: { exitCode: 0, ok: true } }],
      });
      must('edge/resolved/own-banner-gone', !edgeAfter.screen.includes('RunShell 재검증 실패'), 'screen free of RunShell 재검증 실패', summarize(edgeAfter.screen));
      must('edge/resolved/unrelated-banner-kept', edgeAfter.screen.includes('⏸ Blocked: owner approval needed — a person is needed'), 'screen keeps ⏸ Blocked: owner approval needed — a person is needed', summarize(edgeAfter.screen));
      must('edge/resolved/plain-notice-kept', edgeAfter.screen.includes(RESTART_NOTICE), `screen keeps ${RESTART_NOTICE}`, summarize(edgeAfter.screen));

      // 실패 경로 — an injected failed cause revalidation is never recorded as a successful turn: the banner stays,
      // no cleared record appears, and the reverify-failed record says turnSucceeded false · bannerKept true.
      const failed = createBlockedBannerUniverse({ seatCwd: join(ctx.universeRoot, 'seat-op-failed') });
      failed.runInternalTurn({
        reply: 'RunShell failed.',
        plan: makePlanWire([
          { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
        ]),
      });
      const failedReverify = failed.runInternalTurn({
        reply: 'Retried RunShell check.',
        plan: makePlanWire([{ step: 'verify host via RunShell', status: 'completed' }]),
        rows: [
          { role: 'tool', toolName: 'RunShell', toolArgs: { command: 'check-health' }, toolResult: { exitCode: 1, ok: false, error: 'connection refused' } },
        ],
      });
      must('failed/reverify/banner-kept', failedReverify.screen.includes(RUNSHELL_BANNER_SHOWN), `screen keeps ${RUNSHELL_BANNER_SHOWN}`, summarize(failedReverify.screen));
      must('failed/reverify/still-blocked', failedReverify.paneState === 'blocked' && failedReverify.sidebar.includes('⚪✋ OP'), 'paneState blocked · sidebar ⚪✋ OP', `${failedReverify.paneState} / ${summarize(failedReverify.sidebar)}`);
      const reverifyFailed = failed.synthLog.find((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'reverify-failed');
      must(
        'failed/reverify/not-recorded-as-success',
        !failed.synthLog.some((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'cleared')
          && reverifyFailed?.data.causeKey === 'tools:shell'
          && reverifyFailed?.data.reason === 'cause-reverify-failed'
          && JSON.stringify(reverifyFailed?.data.failedGroups) === JSON.stringify(['shell'])
          && reverifyFailed?.data.turnSucceeded === false
          && reverifyFailed?.data.bannerKept === true,
        'no cleared record · reverify-failed: causeKey tools:shell · reason cause-reverify-failed · failedGroups ["shell"] · turnSucceeded false · bannerKept true',
        JSON.stringify(reverifyFailed?.data ?? null),
      );
      const crashed = failed.runInternalTurn({ reply: '', failed: true });
      const reverifyFailedCount = failed.synthLog.filter((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'reverify-failed').length;
      must(
        'failed/crashed-turn/never-success',
        crashed.screen.includes(RUNSHELL_BANNER_SHOWN)
          && !failed.synthLog.some((entry) => entry.category === 'tui.blocked-banner' && entry.event === 'cleared')
          && reverifyFailedCount === 2,
        `crashed turn keeps ${RUNSHELL_BANNER_SHOWN}, records no success, 2× reverify-failed`,
        summarize(crashed.screen),
      );
      const failedLogPath = writeSynthRecord('synth-log-reverify-failed.jsonl', failed.synthLog);
      const failedRows = readJsonlRows(failedLogPath).filter((entry) => entry.category === 'tui.blocked-banner');
      must(
        'failed/record-file/no-success',
        failedRows.length > 0
          && !failedRows.some((entry) => entry.event === 'cleared')
          && failedRows.filter((entry) => entry.event === 'reverify-failed').every((entry) => entry.data.turnSucceeded === false && entry.data.bannerKept === true),
        'record file: zero cleared rows; every reverify-failed row turnSucceeded false · bannerKept true',
        JSON.stringify(failedRows.map((entry) => entry.event)),
      );

      // 실패 경로 — simulate the stale banner (clearing disabled at the notice layer): after cause resolution +
      // a successful turn the old banner still renders, and the fail-closed oracle must reject it.
      const buggy = createBlockedBannerUniverse({ seatCwd: join(ctx.universeRoot, 'seat-op-buggy'), simulateStaleBug: true });
      buggy.runInternalTurn({
        reply: 'RunShell failed.',
        plan: makePlanWire([
          { step: 'verify host via RunShell', status: 'blocked', reason: 'RunShell 재검증 실패: exit 1' },
        ]),
      });
      const buggyAfter = buggy.runInternalTurn({
        reply: 'RunShell 재검증 성공.',
        rows: [{ role: 'tool', toolName: 'Bash', toolArgs: { command: 'true' }, toolResult: { exitCode: 0, ok: true } }],
      });
      must('stale-bug/leftover-banner', buggyAfter.screen.includes(RUNSHELL_BANNER_SHOWN), `screen still shows ${RUNSHELL_BANNER_SHOWN}`, summarize(buggyAfter.screen));
      const oracleStale = verifyBlockedBannerClearedOracle(buggyAfter.screen, buggy.synthLog);
      must('stale-bug/oracle-rejects', oracleStale.ok === false && oracleStale.reason === 'stale-blocked-banner-remained', 'oracle { ok: false, reason: stale-blocked-banner-remained }', JSON.stringify(oracleStale));

      const ok = mismatches.length === 0;
      ctx.recorder.event('simkit.metric', { tasks: 5, completed: ok ? 5 : 0, hints: 0, calls: 0, costUsd: 0 });
      return ok
        ? { ok: true }
        : {
            ok: false,
            diff: `blocked-banner-stale: ${mismatches.length} check(s) failed — first: ${mismatches[0]!.step} (expected ${mismatches[0]!.expected}; observed ${mismatches[0]!.observed})`,
            reason: `first failed check: ${mismatches[0]!.step}`,
          };
    },
  },
];
