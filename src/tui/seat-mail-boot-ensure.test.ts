// IDLE-WITH-WORK-CLAIM-FOR ④ — a hand tab in seats/<SEAT> with no seat-state folder still binds its mail watch (11-30 HAND-16).
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MsgStore } from '../msg/msg-store.js';
import { createSeatMailPlanRuntime, ensureSeatStateDir } from './seat-mail-boot.js';
import { seatTaskQueueFromPromptQueue } from './seat-mail-plan.js';
import { createNextTuiQueue } from './core/queue.js';

test('ensureSeatStateDir: the seats/<SEAT> path segment only (never env) · a non-seat cwd makes nothing', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-state-ensure-'));
  try {
    const home = join(root, 'home');
    const dir = ensureSeatStateDir(join(root, 'seats', 'hand-77'), { home });
    expect(dir !== null && dir.startsWith(home) && dir.endsWith('/HAND-77')).toBe(true);
    expect(existsSync(dir!)).toBe(true);
    expect(ensureSeatStateDir(join(root, 'elsewhere'), { home })).toBeNull();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('boot in seats/<SEAT> without seat-state: the plan runtime binds (was «mail watch not bound»)', () => {
  const root = mkdtempSync(join(tmpdir(), 'seat-state-ensure-boot-'));
  const home = join(root, 'home'); const msgPath = join(root, 'messages.db');
  const store = new MsgStore(msgPath);
  try {
    store.post({ from: 'OP', to: 'HAND-77', body: '[SEAT-ASSIGN] cell CELL-1 → HAND-77' });
    const port = seatTaskQueueFromPromptQueue(createNextTuiQueue());
    const booted = createSeatMailPlanRuntime({ cwd: join(root, 'seats', 'HAND-77'), deps: { home, msgPath, env: {} }, queue: port, planDir: join(root, 'plans') });
    expect(booted.runtime).not.toBeNull();
    expect(booted.header(null, null) ?? '').not.toContain('mail watch not bound');
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
