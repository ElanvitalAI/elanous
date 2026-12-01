// SIM-WORLD capsule-events · TURN-PROGRESS-CAPSULE (0.4.4 P0):
// Proves the merged #41165 turn-progress-capsule contract across 5 seeds × legacy/graph:
//   1. Running turn: 0 tool lines while collapsed, 1 English status row (what · elapsed · esc to interrupt · Step n/m),
//      live inside 2s, 0 Hangul even on Korean prompts, 0 wraps at 80 columns.
//   2. Failure path 1 (delegation failure): status row stays alive and transitions to direct execution.
//   3. Completion: <= 3 main-screen lines (summary + deduplicated artifact paths once + expand hint),
//      folding #40736 stacked `↻ Continuing`, delegated interim incomplete replies, and raw verification blocks.
//   4. On-demand detail (`Ctrl+O`): expands tool activity & verification on demand, folds back cleanly on second toggle.
//   5. Failure path 2 (interrupt key `Esc`): stops cleanly (`⏹ Stopped (Ns)`), no lingering spinner, 80-col English chrome.
import {
  beginTurnProgressCapsule,
  completeTurnProgressCapsule,
  foldTurnReplyForMainScreen,
  noteCapsuleDelegationFallback,
  noteCapsuleStep,
  recordCapsuleToolActivity,
  recordCapsuleVerification,
  renderTurnProgressCapsuleLines,
  stopTurnProgressCapsule,
  toggleTurnProgressCapsuleExpanded,
  TURN_PROGRESS_EXPAND_HINT,
} from '../../../tui/chat/turn-progress-capsule.js';
import { isWorkingRow, WORKING_INTERRUPT_HINT } from '../../../tui/chat/working-row.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function runTurnProgressCapsuleScene(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const cols = 80;
  const tStart = 1_000 + ctx.seed * 100;

  // 1) Running turn: 0 tool lines, 1 English status row within 2s, <= 80 cols
  let running = beginTurnProgressCapsule(`Investigate auth latency regression seed ${ctx.seed}`, tStart, { current: 1, total: 3 });
  running = recordCapsuleToolActivity(running, { phase: 'start', id: 'r1', name: 'Read', target: 'src/auth.ts' }, tStart + 100);
  running = recordCapsuleToolActivity(running, { phase: 'finish', id: 'r1', name: 'Read' }, tStart + 250);
  running = recordCapsuleToolActivity(running, { phase: 'start', id: 'g1', name: 'Grep', target: 'verifyToken' }, tStart + 350);
  running = recordCapsuleToolActivity(running, { phase: 'start', id: 'b1', name: 'Bash', target: 'bun test' }, tStart + 500);

  const runningLines = renderTurnProgressCapsuleLines(running, { nowMs: tStart + 1_500, columns: cols });
  const runRow = runningLines[0] ?? '';
  if (
    runningLines.length !== 1
    || !isWorkingRow(runRow)
    || !runRow.includes('Step 1/3 · Working on')
    || !runRow.includes(`1s • ${WORKING_INTERRUPT_HINT}`)
    || runRow.includes('Read(')
    || runRow.includes('Grep(')
    || runRow.includes('Bash(')
    || /[가-힣]/u.test(runRow)
    || Bun.stringWidth(runRow) > cols
  ) {
    return fail('running-status-contract-violated', { runningLines, width: Bun.stringWidth(runRow) });
  }

  // Korean user prompt still renders strictly English status chrome inside 2s at 80 cols
  const koState = beginTurnProgressCapsule('로그인 지연 원인 조사해줘', tStart + 5_000);
  const koLines = renderTurnProgressCapsuleLines(koState, { nowMs: tStart + 6_200, columns: cols });
  const koRow = koLines[0] ?? '';
  if (
    koLines.length !== 1
    || !koRow.includes(`Working on request (1s • ${WORKING_INTERRUPT_HINT})`)
    || /[가-힣]/u.test(koRow)
    || Bun.stringWidth(koRow) > cols
  ) {
    return fail('korean-prompt-english-chrome-violated', { koLines, width: Bun.stringWidth(koRow) });
  }

  // 2) Failure path: delegation failure keeps status line alive and transitions to direct execution
  let delegated = beginTurnProgressCapsule(`Audit deployment pipeline s${ctx.seed}`, tStart + 10_000, { current: 1, total: 2 });
  delegated = recordCapsuleToolActivity(delegated, { phase: 'start', id: 'ag1', name: 'Agent', target: 'investigator' }, tStart + 10_200);
  delegated = recordCapsuleToolActivity(delegated, { phase: 'finish', id: 'ag1', name: 'Agent', failed: true }, tStart + 11_400);
  const afterFail = renderTurnProgressCapsuleLines(delegated, { nowMs: tStart + 11_800, columns: cols });
  delegated = noteCapsuleDelegationFallback(delegated, { current: 2, total: 2 });
  const stepTwo = renderTurnProgressCapsuleLines(delegated, { nowMs: tStart + 13_000, columns: cols });
  if (
    delegated.status !== 'running'
    || !delegated.delegationFailed
    || afterFail.length !== 1
    || !isWorkingRow(afterFail[0]!)
    || !afterFail[0]!.includes('Delegation failed · continuing directly')
    || !afterFail[0]!.includes(WORKING_INTERRUPT_HINT)
    || Bun.stringWidth(afterFail[0]!) > cols
    || stepTwo.length !== 1
    || !stepTwo[0]!.includes('Step 2/2 · Delegation failed · continuing directly')
    || Bun.stringWidth(stepTwo[0]!) > cols
  ) {
    return fail('delegation-fallback-violated', { afterFail, stepTwo });
  }

  // 3) Completion + Ctrl+O detail toggle + #40736 folding
  let doneState = beginTurnProgressCapsule(`Inspect release notes s${ctx.seed}`, tStart + 20_000);
  doneState = noteCapsuleStep(doneState, 1, 2);
  doneState = recordCapsuleToolActivity(doneState, { phase: 'start', id: 'r2', name: 'Read', target: 'docs/release.md' }, tStart + 20_100);
  doneState = recordCapsuleToolActivity(doneState, { phase: 'finish', id: 'r2', name: 'Read' }, tStart + 20_500);
  doneState = recordCapsuleVerification(doneState, 'python3 verify.py => 12/12 assertions ok');

  const rawReply = [
    '↻ Continuing (next step)',
    '↻ Continuing (doing the delegated work directly)',
    '아직 결과를 작성하지 못했습니다.',
    `Root cause identified for seed ${ctx.seed}; saved summary to reports/auth-audit.md and logs/audit.json.`,
    '```python',
    'assert len(rows) == 12',
    'print("verified ok")',
    '```',
  ].join('\n');

  const folded = foldTurnReplyForMainScreen(rawReply);
  doneState = completeTurnProgressCapsule(doneState, rawReply, tStart + 24_000);
  const collapsed = renderTurnProgressCapsuleLines(doneState, { nowMs: tStart + 24_000, columns: cols });
  if (
    folded.droppedContinueLines !== 2
    || !folded.droppedDelegatedInterim
    || folded.artifactPaths.join(',') !== 'reports/auth-audit.md,logs/audit.json'
    || folded.foldedVerification.length !== 1
    || collapsed.length !== 3
    || !collapsed[0]!.includes('Root cause identified')
    || collapsed[1] !== 'Artifacts: reports/auth-audit.md, logs/audit.json'
    || !collapsed[2]!.includes(`✓ Done (4s) · ${TURN_PROGRESS_EXPAND_HINT}`)
    || collapsed.some(line =>
      line.includes('Read(')
      || line.includes('↻ Continuing')
      || line.includes('assert len(rows)')
      || line.includes('작성하지 못했습니다')
      || Bun.stringWidth(line) > cols,
    )
  ) {
    return fail('completion-collapse-violated', { folded, collapsed });
  }

  const expandedState = toggleTurnProgressCapsuleExpanded(doneState);
  const expanded = renderTurnProgressCapsuleLines(expandedState, { nowMs: tStart + 24_000, columns: cols });
  const reFolded = renderTurnProgressCapsuleLines(toggleTurnProgressCapsuleExpanded(expandedState), { nowMs: tStart + 24_000, columns: cols });
  if (
    expanded.length <= collapsed.length
    || !expanded.some(line => line.includes('Read(release.md)'))
    || !expanded.some(line => line.includes('assert len(rows) == 12'))
    || expanded.some(line => Bun.stringWidth(line) > cols)
    || JSON.stringify(reFolded) !== JSON.stringify(collapsed)
  ) {
    return fail('ctrl-o-toggle-violated', { expanded, reFolded });
  }

  // 4) Failure path: Esc stop clears live status and renders calm 1-line stopped state
  let stopped = beginTurnProgressCapsule(`Long running scan s${ctx.seed}`, tStart + 30_000);
  stopped = recordCapsuleToolActivity(stopped, { phase: 'start', id: 'b2', name: 'Bash', target: 'bun test' }, tStart + 30_500);
  stopped = stopTurnProgressCapsule(stopped, tStart + 32_200);
  const stoppedLines = renderTurnProgressCapsuleLines(stopped, { nowMs: tStart + 35_000, columns: cols });
  if (
    JSON.stringify(stoppedLines) !== JSON.stringify(['⏹ Stopped (2s)'])
    || isWorkingRow(stoppedLines[0]!)
    || /[가-힣]/u.test(stoppedLines[0]!)
    || Bun.stringWidth(stoppedLines[0]!) > cols
  ) {
    return fail('esc-stop-violated', { stoppedLines });
  }

  ctx.recorder.event('capsule-events:turn-progress-capsule', {
    seed: ctx.seed,
    engine: ctx.engine,
    runningLineCount: runningLines.length,
    collapsedLineCount: collapsed.length,
    expandedLineCount: expanded.length,
    delegationFallback: stepTwo[0],
    stoppedRow: stoppedLines[0],
  });
  return { ok: true };
}

const turnProgressCapsuleScenario: SimWorldScenario = {
  id: 'TURN-PROGRESS-CAPSULE',
  title: '1-line 80-col English turn progress capsule (0 tool lines collapsed · delegation fallback · <=3 lines done + artifact paths · Ctrl+O expand · Esc stop)',
  run: runTurnProgressCapsuleScene,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [turnProgressCapsuleScenario];
