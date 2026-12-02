import { describe, expect, test } from 'bun:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildScheduleWakeupHostTool, createFileWakeupPersistence, createWakeupScheduler } from './schedule-wakeup.js';

describe('single TUI per-turn cap: concurrent calls and restart', () => {
  test('parallel IPC-style calls share one budget; list is free and a new turn resets it', async () => {
    let turn = 'turn-1';
    const scheduler = createWakeupScheduler({
      // 출처: #41217 동시 등록 시험 — 5개 호출 중 3개 허용, 2개 거부를 검증하는 시험 예산.
      currentTurnId: () => turn, maxCallsPerTurn: 3,
      startTurnIfIdle: () => ({ opened: false, reason: 'NotIdle', detail: 'busy' }),
    });
    const tool = buildScheduleWakeupHostTool(scheduler);
    const call = (args: Record<string, unknown>) => tool.handler(args, {} as never) as Promise<Record<string, unknown>>;
    const results = await Promise.all(Array.from({ length: 5 }, (_, i) => call({ reason: `parallel-${i}`, delaySeconds: 120 })));
    expect(results.filter(r => r.scheduled)).toHaveLength(3);
    expect(results.filter(r => typeof r.error === 'string' && r.error.includes('상한'))).toHaveLength(2);
    expect(scheduler.list()).toHaveLength(3);
    expect((await call({ action: 'list' })).wakeups).toHaveLength(3);
    expect((await call({ action: 'cancel', id: scheduler.list()[0]!.id })).error).toContain('상한');
    turn = 'turn-2';
    expect((await call({ action: 'cancel', id: scheduler.list()[0]!.id })).cancelled).toBeDefined();
    scheduler.dispose();
  });

  test('restart restores wakes but not the previous process turn budget even if the turn id repeats', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'wakeup-turn-fu-')), 'wakes.json');
    const deps = () => ({
      persist: createFileWakeupPersistence(file), currentTurnId: () => 'turn-1', maxCallsPerTurn: 2,
      startTurnIfIdle: () => ({ opened: false as const, reason: 'NotIdle' as const, detail: 'busy' }),
    });
    const first = createWakeupScheduler(deps());
    expect(first.schedule({ reason: 'saved', delaySeconds: 120 }).ok).toBe(true);
    expect(first.tryCancel('missing').ok).toBe(false);
    expect(first.schedule({ reason: 'capped', delaySeconds: 120 }).ok).toBe(false);
    first.dispose();
    const second = createWakeupScheduler(deps());
    expect(second.list().map(e => e.reason)).toEqual(['saved']);
    expect(second.schedule({ reason: 'after reboot', delaySeconds: 120 }).ok).toBe(true);
    expect(second.tryCancel(second.list().find(e => e.reason === 'saved')!.id)).toEqual({ ok: true });
    expect(second.tryCancel('missing')).toMatchObject({ ok: false, capped: true });
    second.dispose();
  });
});
