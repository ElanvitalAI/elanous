import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createGoalContinue,
  FILE_WRITE_FAILED_CONTINUE_PROMPT,
  missingPlanArtifacts,
  turnHasUnresolvedFileWrite,
} from './goal-continue.js';
import { CONTINUE_REASON, continueBanner } from '../chat/continue-banner.js';
import { parsePlanWire } from '../../code-edit/plan-wire.js';

describe('structured deliverable detection', () => {
  test('retains declared paths across the wire and detects missing files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'goal-artifacts-'));
    try {
      const written = join(dir, 'written.txt');
      const missing = join(dir, 'missing.txt');
      writeFileSync(written, 'ok');
      const wire = parsePlanWire({ version: 2, versionAtTurnStart: 1, steps: [{ step: 'write', status: 'completed', artifacts: [written, missing, missing] }] });
      expect(wire?.steps[0]?.artifacts).toEqual([written, missing, missing]);
      expect(missingPlanArtifacts(wire)).toEqual([missing]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test('rejects untrusted relative paths and treats directories as missing files', () => {
    expect(parsePlanWire({ version: 1, versionAtTurnStart: 0, steps: [{ step: 'write', status: 'completed', artifacts: ['relative.txt'] }] })).toBeUndefined();
    expect(missingPlanArtifacts({ version: 1, versionAtTurnStart: 0, steps: [{ step: 'write', status: 'completed', artifacts: [tmpdir()] }] })).toEqual([tmpdir()]);
  });

  test('detects unresolved file writes across Write/write_file/Edit tools and clears after a successful write', () => {
    expect(turnHasUnresolvedFileWrite([
      { role: 'tool', toolName: 'write_file', toolArgs: { path: '/tmp/a.md' }, toolResult: 'Error: ENOSPC' },
    ])).toBe(true);
    expect(turnHasUnresolvedFileWrite([
      { role: 'tool', toolName: 'write_file', toolArgs: { path: '/tmp/a.md' }, toolResult: 'Error: ENOSPC' },
      { role: 'tool', toolName: 'write_file', toolArgs: { path: '/tmp/a.md' }, toolResult: { ok: true } },
    ])).toBe(false);
    expect(turnHasUnresolvedFileWrite([
      { role: 'tool', toolName: 'Write', toolArgs: { file_path: '/tmp/denied.md' }, toolResult: { denied: true, status: 'permission-denied' } },
    ])).toBe(false);
  });

  test('missing declared artifact or failed file write opens continuation with missingArtifact banner even on non-pledge reply', () => {
    const dir = mkdtempSync(join(tmpdir(), 'goal-artifacts-continue-'));
    try {
      const target = join(dir, 'MEMORY-CONTRACT.md');
      const opened: Array<{ input: string; reason?: string }> = [];
      const logs: Array<{ category: string; event: string; data: Record<string, unknown> }> = [];
      const gc = createGoalContinue({
        startTurnIfIdle: (input, opts) => {
          opened.push({ input, reason: opts.reason });
          return { opened: true, turnId: `auto-${opened.length}` };
        },
        isEnabled: () => true,
        planNudge: true,
        defer: () => {},
        log: (category, event, data) => { logs.push({ category, event, data }); },
      });
      const plan = parsePlanWire({
        version: 2,
        versionAtTurnStart: 1,
        steps: [{ step: 'write memory contract', status: 'completed', artifacts: [target] }],
      });
      gc.noteTurnEnded({
        lines: ['구현 내용을 확인하기 전에는 이 항목들을 사실로 단정할 수 없습니다.'],
        plan,
        rows: [{ role: 'tool', toolName: 'Write', toolArgs: { file_path: target }, toolResult: { ok: false, error: 'ENOSPC' } }],
      });
      const first = gc.check();
      expect(first).toEqual({ opened: true, reason: 'file-write-failed' });
      expect(opened).toHaveLength(1);
      expect(opened[0]!.input).toBe(FILE_WRITE_FAILED_CONTINUE_PROMPT);
      expect(opened[0]!.reason).toBe(CONTINUE_REASON.missingArtifact);
      expect(continueBanner('goal-continue', opened[0]!.reason)).toBe('↻ Continuing (saving requested artifact)');
      expect(logs.some(item => item.event === 'armed' && item.data.unresolvedFileWrite === true)).toBe(true);

      writeFileSync(target, '# Memory Contract\n');
      gc.noteTurnEnded({
        lines: ['Saved MEMORY-CONTRACT.md'],
        plan,
        rows: [{ role: 'tool', toolName: 'Write', toolArgs: { file_path: target }, toolResult: { ok: true } }],
      });
      expect(gc.check()).toEqual({ opened: false, reason: 'not-armed' });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
