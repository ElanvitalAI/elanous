/**
 * TURN-PROGRESS-CAPSULE — unit & state-machine verification:
 *   - Collapsed main screen while running: 0 tool lines, exactly 1 English status row
 *     (what · elapsed · esc to interrupt · optional Step n/m), <= 80 cols (0 breaks).
 *   - Delegation failure: status row stays alive and transitions to direct execution.
 *   - Completion: <= 3 main-screen lines (summary + artifact paths once + detail hint),
 *     intermediate delegated incomplete replies / stacked `↻ Continuing` / raw verification output folded.
 *   - Expand key (`Ctrl+O`): unfolds per-call tool activity and verification output on demand.
 *   - Stop key (`Esc`): stops progress cleanly (`⏹ Stopped (Ns)`), no lingering spinner.
 */

import { describe, expect, test } from 'bun:test';
import {
  beginTurnProgressCapsule,
  completeTurnProgressCapsule,
  extractArtifactPaths,
  foldTurnReplyForMainScreen,
  noteCapsuleDelegationFallback,
  noteCapsuleStep,
  recordCapsuleToolActivity,
  recordCapsuleVerification,
  renderTurnProgressCapsuleLines,
  sanitizeCapsuleTaskLabel,
  stopTurnProgressCapsule,
  toggleTurnProgressCapsuleExpanded,
  TURN_PROGRESS_EXPAND_HINT,
} from './turn-progress-capsule.js';
import { WORKING_INTERRUPT_HINT, isWorkingRow } from './working-row.js';

describe('TURN-PROGRESS-CAPSULE — collapsed main-screen progress & 80-col English contract', () => {
  test('running turn emits 0 tool lines and exactly 1 English status row fitting 80 cols', () => {
    let state = beginTurnProgressCapsule('Investigate auth latency regression across services', 1_000, { current: 1, total: 3 });
    state = recordCapsuleToolActivity(state, { phase: 'start', id: 't1', name: 'Read', target: 'src/auth.ts' }, 1_100);
    state = recordCapsuleToolActivity(state, { phase: 'finish', id: 't1', name: 'Read' }, 1_300);
    state = recordCapsuleToolActivity(state, { phase: 'start', id: 't2', name: 'Grep', target: 'verifyToken' }, 1_400);
    state = recordCapsuleToolActivity(state, { phase: 'start', id: 't3', name: 'Bash', target: 'bun test' }, 1_600);

    const lines = renderTurnProgressCapsuleLines(state, { nowMs: 2_500, columns: 80 });
    expect(lines).toHaveLength(1);
    const row = lines[0]!;
    expect(isWorkingRow(row)).toBe(true);
    expect(row).toContain('Step 1/3 · Working on');
    expect(row).toContain(`1s • ${WORKING_INTERRUPT_HINT}`);
    expect(row).not.toContain('Read(');
    expect(row).not.toContain('Grep(');
    expect(row).not.toContain('Bash(');
    expect(row).not.toMatch(/[가-힣]/u);
    expect(Bun.stringWidth(row)).toBeLessThanOrEqual(80);

    // Non-ASCII / Korean request still produces strictly English status chrome
    const koState = beginTurnProgressCapsule('로그인 지연 원인 조사해줘', 5_000);
    const koLines = renderTurnProgressCapsuleLines(koState, { nowMs: 6_200, columns: 80 });
    expect(koLines).toHaveLength(1);
    expect(koLines[0]).toContain(`Working on request (1s • ${WORKING_INTERRUPT_HINT})`);
    expect(koLines[0]).not.toMatch(/[가-힣]/u);
    expect(Bun.stringWidth(koLines[0]!)).toBeLessThanOrEqual(80);
  });

  test('delegation failure keeps status line alive and switches to direct execution', () => {
    let state = beginTurnProgressCapsule('Audit deployment pipeline', 10_000, { current: 1, total: 2 });
    state = recordCapsuleToolActivity(state, { phase: 'start', id: 'ag1', name: 'Agent', target: 'investigator' }, 10_200);
    state = recordCapsuleToolActivity(state, { phase: 'finish', id: 'ag1', name: 'Agent', failed: true }, 11_400);

    expect(state.status).toBe('running');
    expect(state.delegationFailed).toBe(true);

    const afterFail = renderTurnProgressCapsuleLines(state, { nowMs: 11_800, columns: 80 });
    expect(afterFail).toHaveLength(1);
    expect(isWorkingRow(afterFail[0]!)).toBe(true);
    expect(afterFail[0]).toContain('Delegation failed · continuing directly');
    expect(afterFail[0]).toContain(WORKING_INTERRUPT_HINT);
    expect(Bun.stringWidth(afterFail[0]!)).toBeLessThanOrEqual(80);

    state = noteCapsuleDelegationFallback(state, { current: 2, total: 2 });
    const stepTwo = renderTurnProgressCapsuleLines(state, { nowMs: 13_000, columns: 80 });
    expect(stepTwo).toHaveLength(1);
    expect(stepTwo[0]).toContain('Step 2/2 · Delegation failed · continuing directly');
    expect(Bun.stringWidth(stepTwo[0]!)).toBeLessThanOrEqual(80);
  });

  test('completion shows summary + artifact paths once (<= 3 lines), folds verification & tools until Ctrl+O expand', () => {
    let state = beginTurnProgressCapsule('Inspect release notes', 20_000);
    state = noteCapsuleStep(state, 1, 2);
    state = recordCapsuleToolActivity(state, { phase: 'start', id: 'r1', name: 'Read', target: 'docs/release.md' }, 20_100);
    state = recordCapsuleToolActivity(state, { phase: 'finish', id: 'r1', name: 'Read' }, 20_500);
    state = recordCapsuleVerification(state, 'python3 verify.py => 12/12 assertions ok');

    const rawReply = [
      '↻ Continuing (next step)',
      '↻ Continuing (doing the delegated work directly)',
      '아직 결과를 작성하지 못했습니다.',
      'Root cause identified and verified; saved summary to reports/auth-audit.md and logs/audit.json.',
      '```python',
      'assert len(rows) == 12',
      'print("verified ok")',
      '```',
    ].join('\n');

    const folded = foldTurnReplyForMainScreen(rawReply);
    expect(folded.droppedContinueLines).toBe(2);
    expect(folded.droppedDelegatedInterim).toBe(true);
    expect(folded.artifactPaths).toEqual(['reports/auth-audit.md', 'logs/audit.json']);
    expect(folded.foldedVerification).toHaveLength(1);

    state = completeTurnProgressCapsule(state, rawReply, 24_000);
    const collapsed = renderTurnProgressCapsuleLines(state, { nowMs: 24_000, columns: 80 });
    expect(collapsed).toHaveLength(3);
    expect(collapsed[0]).toContain('Root cause identified');
    expect(collapsed[1]).toBe('Artifacts: reports/auth-audit.md, logs/audit.json');
    expect(collapsed[2]).toContain(`✓ Done (4s) · ${TURN_PROGRESS_EXPAND_HINT}`);
    for (const line of collapsed) {
      expect(line).not.toContain('Read(');
      expect(line).not.toContain('↻ Continuing');
      expect(line).not.toContain('assert len(rows)');
      expect(line).not.toContain('작성하지 못했습니다');
      expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);
    }

    // Pressing Ctrl+O expands tool calls & folded verification on demand
    const expandedState = toggleTurnProgressCapsuleExpanded(state);
    const expanded = renderTurnProgressCapsuleLines(expandedState, { nowMs: 24_000, columns: 80 });
    expect(expanded.length).toBeGreaterThan(collapsed.length);
    expect(expanded.some(line => line.includes('Read(release.md)'))).toBe(true);
    expect(expanded.some(line => line.includes('assert len(rows) == 12'))).toBe(true);
    for (const line of expanded) expect(Bun.stringWidth(line)).toBeLessThanOrEqual(80);

    // Pressing Ctrl+O again folds back to <= 3 lines and 0 tool lines
    const reFolded = renderTurnProgressCapsuleLines(toggleTurnProgressCapsuleExpanded(expandedState), { nowMs: 24_000, columns: 80 });
    expect(reFolded).toEqual(collapsed);
  });

  test('stop key (Esc) clears live status and renders a calm 1-line stopped state', () => {
    let state = beginTurnProgressCapsule('Long running scan', 30_000);
    state = recordCapsuleToolActivity(state, { phase: 'start', id: 'b1', name: 'Bash', target: 'bun test' }, 30_500);
    state = stopTurnProgressCapsule(state, 32_200);

    const lines = renderTurnProgressCapsuleLines(state, { nowMs: 35_000, columns: 80 });
    expect(lines).toEqual(['⏹ Stopped (2s)']);
    expect(isWorkingRow(lines[0]!)).toBe(false);
    expect(lines[0]).not.toMatch(/[가-힣]/u);
    expect(Bun.stringWidth(lines[0]!)).toBeLessThanOrEqual(80);
  });

  test('sanitizeCapsuleTaskLabel & extractArtifactPaths stay clean and deduplicated', () => {
    expect(sanitizeCapsuleTaskLabel('Bearer secret123 check release status now')).toBe('check release status now');
    expect(extractArtifactPaths('Saved to docs/a.md and /tmp/b.json (repeat docs/a.md)')).toEqual(['docs/a.md', '/tmp/b.json']);
  });
});
